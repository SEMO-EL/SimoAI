"""Local streaming speech service. Started and stopped by SimoAI."""
import asyncio
import concurrent.futures
import gc
import json
import os
from pathlib import Path
import threading

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("TORCHDYNAMO_DISABLE", "1")

import numpy as np
import torch
from aiohttp import web, WSMsgType
from scipy.signal import resample_poly
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, StoppingCriteria, StoppingCriteriaList
import onnxruntime as ort
from kokoro_onnx import Kokoro

torch.set_num_threads(4)
ROOT = Path(__file__).resolve().parent.parent
STT_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=1)
TTS_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=1)
SPEECH_LOCK = asyncio.Lock()
TTS_LOCK = asyncio.Lock()
catalog = json.loads((ROOT / "public" / "voice-catalog.json").read_text(encoding="utf-8"))
voices = {voice["id"]: voice for voice in catalog["voices"]}
tts = None
stt = None
state = {"ready": False, "stage": "Starting voice service", "error": ""}


def clear_recognizer():
    global stt
    stt = None
    gc.collect()
    torch.cuda.empty_cache()


def load_tts():
    global tts
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    directory = ROOT / "runtime" / "voice-models" / "kokoro"
    session = ort.InferenceSession(str(directory / "kokoro-v1.0.onnx"), sess_options=options,
                                  providers=["CPUExecutionProvider"])
    tts = Kokoro.from_session(session, str(directory / "voices-v1.0.bin"))
    missing = set(voices) - set(tts.get_voices())
    if missing:
        raise RuntimeError("Kokoro voice bank is missing " + ", ".join(sorted(missing)))
    # Warm the CPU inference graph before the first conversation.
    tts.create("Hello, I am ready.", voice="af_heart", lang="en-us")


class SpeechRecognizer:
    def __init__(self):
        if not torch.cuda.is_available():
            raise RuntimeError("Transcribe 2 Full needs the NVIDIA CUDA runtime on this PC.")
        directory = ROOT / "runtime/voice-models/hub/models--CohereLabs--cohere-transcribe-2.0/snapshots/48365bd792a8542f8a833ee468c261106a9dc80d"
        self.processor = AutoProcessor.from_pretrained(directory, local_files_only=True)
        self.model = AutoModelForSpeechSeq2Seq.from_pretrained(
            directory, local_files_only=True, dtype=torch.bfloat16,
            attn_implementation="sdpa").to("cuda").eval()
        # Warm recognition before enabling the microphone.
        self.transcribe(np.zeros(24000, dtype=np.float32), "en", threading.Event())

    @torch.inference_mode()
    def transcribe(self, pcm, language, cancelled):
        if cancelled.is_set() or not len(pcm):
            return ""
        audio = resample_poly(pcm, 2, 3).astype(np.float32)
        inputs = self.processor.apply_transcription_request(
            audio, language=language, transcript_mode="verbatim").to("cuda", dtype=torch.bfloat16)
        outputs = self.model.generate(
            **inputs, max_new_tokens=256,
            stopping_criteria=StoppingCriteriaList([CancelTranscription(cancelled)]))
        if cancelled.is_set():
            return ""
        return self.processor.decode(outputs, skip_special_tokens=True,
                                     audio_chunk_index=inputs["audio_chunk_index"])[0].strip()


class CancelTranscription(StoppingCriteria):
    def __init__(self, cancelled):
        self.cancelled = cancelled

    def __call__(self, input_ids, scores, **kwargs):
        return self.cancelled.is_set()


async def initialize(app):
    async def load():
        try:
            state["stage"] = "Loading Kokoro voices"
            await asyncio.get_running_loop().run_in_executor(TTS_POOL, load_tts)
            state.update(ready=True, stage="Voice ready", error="")
        except Exception as error:
            state.update(ready=False, stage="Voice unavailable", error=str(error))
            print("Voice initialization failed:", error, flush=True)
    app["initialization"] = asyncio.create_task(load())


async def status(request):
    return web.json_response({**state, "service": "SimoAI Voice", "engine": "Kokoro-82M", "voiceCount": len(voices), "sttLoaded": stt is not None,
                              "recognizer": "Cohere Transcribe 2 Full", "recognizerModel": "CohereLabs/cohere-transcribe-2.0",
                              "sampleRate": 24000, "languages": ["english", "french"]})


async def speech_socket(request):
    global stt
    socket = web.WebSocketResponse(max_msg_size=24000 * 4 * 5, heartbeat=20)
    await socket.prepare(request)
    if SPEECH_LOCK.locked():
        await socket.send_json({"type": "error", "message": "Another voice conversation is active."})
        await socket.close()
        return socket
    async with SPEECH_LOCK:
        loop = asyncio.get_running_loop()
        tasks = set()
        cancellations = set()
        generation = 0
        utterance = 0
        chunks = []
        samples = 0
        recording = True
        language = "fr" if request.query.get("language") == "fr" else "en"

        def cancel_pending():
            for cancelled in cancellations:
                cancelled.set()

        async def recognize(pcm, current, identifier, cancelled):
            try:
                text = await loop.run_in_executor(STT_POOL, stt.transcribe, pcm, language, cancelled)
                if not cancelled.is_set() and current == generation and not socket.closed:
                    await socket.send_json({"type": "transcript" if text else "no_speech",
                                            "text": text, "final": True, "utterance": identifier})
            except Exception as error:
                if not cancelled.is_set() and not socket.closed:
                    await socket.send_json({"type": "error", "message": str(error)})
            finally:
                cancellations.discard(cancelled)

        try:
            if stt is None:
                await socket.send_json({"type": "state", "state": "loading", "message": "Loading Transcribe 2 Full speech recognition"})
                loading = loop.run_in_executor(STT_POOL, SpeechRecognizer)
                try:
                    stt = await asyncio.shield(loading)
                except asyncio.CancelledError:
                    stt = await loading
                    raise
            await socket.send_json({"type": "ready", "sampleRate": 24000, "recognizer": "Cohere Transcribe 2 Full"})

            async for message in socket:
                if message.type == WSMsgType.BINARY:
                    if len(message.data) % 4:
                        raise ValueError("Invalid microphone audio packet.")
                    pcm = np.frombuffer(message.data, dtype="<f4")
                    if not np.isfinite(pcm).all():
                        raise ValueError("Invalid microphone samples.")
                    if recording:
                        samples += len(pcm)
                        if samples > 24000 * 60:
                            raise ValueError("Keep each spoken turn under one minute.")
                        chunks.append(pcm.copy())
                elif message.type == WSMsgType.TEXT:
                    command = json.loads(message.data)
                    if command.get("type") in ("speech_start", "interrupt"):
                        cancel_pending()
                        generation += 1
                        utterance = command.get("utterance", generation)
                        chunks = []
                        samples = 0
                        recording = command["type"] == "speech_start"
                    elif command.get("type") == "speech_end":
                        recording = False
                    elif command.get("type") == "commit" and chunks:
                        recording = False
                        cancelled = threading.Event()
                        cancellations.add(cancelled)
                        task = asyncio.create_task(recognize(np.concatenate(chunks), generation, utterance, cancelled))
                        tasks.add(task)
                        task.add_done_callback(tasks.discard)
                        chunks = []
                        samples = 0
                elif message.type == WSMsgType.ERROR:
                    break
        except Exception as error:
            if not socket.closed:
                await socket.send_json({"type": "error", "message": str(error)})
        finally:
            cancel_pending()
            await asyncio.gather(*tasks, return_exceptions=True)
            if stt is not None:
                await loop.run_in_executor(STT_POOL, clear_recognizer)
            await socket.close()
    return socket


async def synthesize(request):
    body = await request.json()
    text = str(body.get("text", "")).strip()
    language = body.get("language", "english")
    voice = body.get("voice", "ff_siwis" if language == "french" else "af_heart")
    if not text or len(text) > 1500 or voice not in voices or voices[voice]["language"] != language:
        return web.json_response({"error": "Invalid speech text, voice or language."}, status=400)
    if not state["ready"]:
        return web.json_response({"error": state["error"] or state["stage"]}, status=503)
    response = web.StreamResponse(headers={"Content-Type": "application/octet-stream",
                                         "X-Sample-Rate": "24000", "Cache-Control": "no-store"})
    loop = asyncio.get_running_loop()
    chunks = asyncio.Queue(maxsize=16)
    cancelled = threading.Event()

    def produce():
        try:
            samples, sample_rate = tts.create(text, voice=voice, lang=voices[voice]["locale"])
            if sample_rate != 24000:
                raise RuntimeError("Unexpected Kokoro sample rate.")
            for offset in range(0, len(samples), 1920):
                if cancelled.is_set():
                    break
                pcm = np.asarray(samples[offset:offset + 1920], dtype="<f4").tobytes()
                future = asyncio.run_coroutine_threadsafe(chunks.put(pcm), loop)
                while not cancelled.is_set():
                    try:
                        future.result(timeout=0.2)
                        break
                    except concurrent.futures.TimeoutError:
                        continue
                if cancelled.is_set():
                    future.cancel()
                    break
        except Exception as error:
            asyncio.run_coroutine_threadsafe(chunks.put(error), loop)
        finally:
            if not cancelled.is_set():
                asyncio.run_coroutine_threadsafe(chunks.put(None), loop)

    async with TTS_LOCK:
        task = loop.run_in_executor(TTS_POOL, produce)
        try:
            first = await chunks.get()
            if isinstance(first, Exception):
                raise first
            await response.prepare(request)
            while first is not None:
                if isinstance(first, Exception):
                    raise first
                await response.write(first)
                first = await chunks.get()
            await response.write_eof()
        finally:
            cancelled.set()
            await task
    return response


async def release(request):
    global stt
    if SPEECH_LOCK.locked():
        return web.json_response({"error": "Close the voice session first."}, status=409)
    await asyncio.get_running_loop().run_in_executor(STT_POOL, clear_recognizer)
    return web.json_response({"ok": True})


app = web.Application(client_max_size=16384)
app.add_routes([web.get("/status", status), web.get("/stt", speech_socket),
                web.post("/tts", synthesize), web.post("/release", release)])
app.on_startup.append(initialize)
if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=int(os.environ.get("SIMOAI_VOICE_PORT", "11437")),
                access_log=None, handler_cancellation=True)
