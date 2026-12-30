"""Run one recognizer at a time and preserve per-clip local measurements."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import statistics
import subprocess
import time
import unicodedata

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TORCHDYNAMO_DISABLE", "1")

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly
import torch

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs/benchmarks/asr-2026-12-08"
torch.set_num_threads(4)


def words(text):
    text = unicodedata.normalize("NFKD", text.lower())
    text = "".join(c if c.isalnum() or c.isspace() else " " for c in text if not unicodedata.combining(c))
    return text.split()


def distance(reference, hypothesis):
    previous = list(range(len(hypothesis) + 1))
    for index, word in enumerate(reference, 1):
        current = [index]
        for column, candidate in enumerate(hypothesis, 1):
            current.append(min(current[-1] + 1, previous[column] + 1,
                               previous[column - 1] + (word != candidate)))
        previous = current
    return previous[-1]


def gpu_sync():
    torch.cuda.synchronize()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model", choices=["kyutai", "nano", "full"])
    parser.add_argument("--with-chat", action="store_true", help="Measure short utterances alongside the normal Qwen3 8B voice model")
    args = parser.parse_args()
    if args.model == "kyutai":
        raise SystemExit("Kyutai was retired after the December 8 benchmark. Its original measurements are saved in outputs/benchmarks/asr-2026-12-08/kyutai.json.")
    fixtures = json.loads((OUT / "fixtures.json").read_text(encoding="utf-8"))
    if args.model == "kyutai":
        fixtures = [case for case in fixtures if case["language"] in ["en", "fr"]]
    if args.with_chat:
        fixtures = [case for case in fixtures if case["id"] in ["command-0", "command-2", "command-6", "command-8"]]
        import requests
        response = requests.post("http://127.0.0.1:11435/api/generate", json={
            "model": "qwen3:8b", "keep_alive": "10m", "options": {"num_ctx": 4096}}, timeout=60)
        response.raise_for_status()
    torch.manual_seed(42)
    torch.cuda.reset_peak_memory_stats()
    loaded_at = time.perf_counter()
    if args.model == "kyutai":
        os.environ["HF_HOME"] = str(ROOT / "runtime/voice-models")
        spec = importlib.util.spec_from_file_location("simoai_voice", ROOT / "scripts/voice-worker.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        model = module.SpeechRecognizer()
        processor = None
        model_id = "kyutai/stt-1b-en_fr-candle"
        revision = "existing SimoAI installation"
    else:
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
        paths = json.loads((OUT / "model-paths.json").read_text(encoding="utf-8"))
        info = next(item for item in paths if ("nano" in item["model"]) == (args.model == "nano"))
        model_id, revision = info["model"], info["revision"]
        processor = AutoProcessor.from_pretrained(info["path"], local_files_only=True)
        model = AutoModelForSpeechSeq2Seq.from_pretrained(info["path"], torch_dtype=torch.bfloat16,
                                                        local_files_only=True, attn_implementation="sdpa").to("cuda").eval()
    gpu_sync()
    load_seconds = time.perf_counter() - loaded_at
    coexistence = None
    if args.with_chat:
        chat_start = time.perf_counter()
        response = requests.post("http://127.0.0.1:11435/api/chat", json={
            "model": "qwen3:8b", "stream": False, "think": False, "keep_alive": "10m",
            "messages": [{"role": "user", "content": "What is two plus two? Answer with just the number."}],
            "options": {"num_ctx": 4096, "num_predict": 16, "temperature": 0}}, timeout=60)
        response.raise_for_status()
        coexistence = {"chat_seconds": time.perf_counter() - chat_start, "chat_response": response.json(),
                       "total_gpu_used_mib": subprocess.check_output([
                           "nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], text=True).strip()}
    print(json.dumps({"model": args.model, "startup_seconds": load_seconds}), flush=True)

    def transcribe(case, paced=False):
        rate, audio = wavfile.read(case["path"])
        audio = audio.astype(np.float32)
        gpu_sync()
        start = time.perf_counter()
        if processor is not None:
            inputs = processor.apply_transcription_request(audio, language=case["language"], transcript_mode="verbatim")
            inputs = inputs.to("cuda", dtype=torch.bfloat16)
            with torch.inference_mode():
                outputs = model.generate(**inputs, max_new_tokens=256)
            text = processor.decode(outputs, skip_special_tokens=True,
                                    audio_chunk_index=inputs["audio_chunk_index"])[0]
            gpu_sync()
            elapsed = time.perf_counter() - start
            return text, elapsed, elapsed
        # Match the 24 kHz stream and eight-frame commit flush used by SimoAI.
        audio = resample_poly(audio, 3, 2).astype(np.float32)
        model.reset()
        audio = np.pad(audio, (0, (-len(audio)) % model.size))
        text = ""
        for offset in range(0, len(audio), model.size):
            if paced:
                arrival = start + (offset + model.size) / 24000
                time.sleep(max(0, arrival - time.perf_counter()))
            piece, _ = model.step(audio[offset:offset + model.size])
            text += piece
        gpu_sync()
        flush_start = time.perf_counter()
        for _ in range(8):
            piece, _ = model.step(np.zeros(model.size, dtype=np.float32))
            text += piece
        gpu_sync()
        end = time.perf_counter()
        return text.strip(), end - start, end - (start + case["seconds"]) if paced else end - flush_start

    # Discard the warmup before measuring the same fixed corpus.
    transcribe(next(case for case in fixtures if case["category"] == "synthetic-command"))
    results = []
    for index, case in enumerate(fixtures):
        repeats = 2
        measured = [transcribe(case) for _ in range(repeats)]
        reference = words(case["text"])
        hypothesis = words(measured[-1][0])
        result = {**case, "transcript": measured[-1][0], "reference_words": len(reference),
                  "word_errors": distance(reference, hypothesis),
                  "seconds_runs": [item[1] for item in measured],
                  "median_compute_seconds": statistics.median(item[1] for item in measured),
                  "flush_seconds": statistics.median(item[2] for item in measured),
                  "repeat_transcripts_match": measured[0][0] == measured[1][0]}
        results.append(result)
        summary = {"model": args.model, "id": case["id"], "errors": result["word_errors"],
                   "words": len(reference), "seconds": round(result["median_compute_seconds"], 3),
                   "transcript": result["transcript"]}
        print(json.dumps(summary, ensure_ascii=False), flush=True)
        payload = {"model": model_id, "revision": revision, "dtype": "bfloat16", "load_seconds": load_seconds,
                   "gpu": torch.cuda.get_device_name(), "peak_allocated_gb": torch.cuda.max_memory_allocated() / 1e9,
                   "peak_reserved_gb": torch.cuda.max_memory_reserved() / 1e9, "coexistence": coexistence, "results": results}
        suffix = "-with-chat" if args.with_chat else ""
        (OUT / (args.model + suffix + ".json")).write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    if args.model == "kyutai":
        paced_results = []
        for case in fixtures:
            if case["id"] not in ["command-0", "command-2", "command-6", "en_us-1671__row_000110"]:
                continue
            text, elapsed, tail = transcribe(case, paced=True)
            paced_results.append({"id": case["id"], "seconds": elapsed, "tail_seconds": tail, "text": text})
        payload["paced_checks"] = paced_results
        (OUT / ("kyutai" + suffix + ".json")).write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Finished", args.model, flush=True)


if __name__ == "__main__":
    main()
