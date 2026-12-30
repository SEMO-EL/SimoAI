"""Check phrase buffering, language, cancellation and cleanup for Transcribe 2."""
import asyncio
import importlib.util
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("voice_worker", ROOT / "scripts/voice-worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class Recognition:
    def __init__(self):
        self.started = threading.Event()
        self.calls = []

    def transcribe(self, pcm, language, cancelled):
        self.calls.append((len(pcm), language))
        if np.isclose(pcm[0], .1):
            self.started.set()
            cancelled.wait(3)
            return "stale first phrase"
        return "second phrase" if np.any(pcm) else ""


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_buffer_cancel_silence_and_cleanup(self):
        recognizer = Recognition()
        with patch.object(worker, "SpeechRecognizer", return_value=recognizer), patch.object(worker, "load_tts"):
            async with TestClient(TestServer(worker.app)) as client:
                socket = await client.ws_connect("/stt?language=fr")
                while (await socket.receive_json())["type"] != "ready":
                    pass
                await socket.send_json({"type": "speech_start", "utterance": 1})
                await socket.send_bytes(np.full(13, .1, dtype="<f4").tobytes())
                await socket.send_json({"type": "commit"})
                self.assertTrue(await asyncio.to_thread(recognizer.started.wait, 2))

                # A new turn cancels inference and suppresses its late transcript.
                await socket.send_json({"type": "speech_start", "utterance": 2})
                await socket.send_bytes(np.full(5, .2, dtype="<f4").tobytes())
                await socket.send_bytes(np.full(8, .2, dtype="<f4").tobytes())
                await socket.send_json({"type": "speech_end"})
                await socket.send_json({"type": "commit"})
                event = await asyncio.wait_for(socket.receive_json(), 3)
                self.assertEqual(event["text"], "second phrase")
                self.assertEqual(event["utterance"], 2)
                self.assertTrue(event["final"])
                self.assertEqual(recognizer.calls, [(13, "fr"), (13, "fr")])

                await socket.send_json({"type": "speech_start", "utterance": 3})
                await socket.send_bytes(np.zeros(17, dtype="<f4").tobytes())
                await socket.send_json({"type": "commit"})
                event = await asyncio.wait_for(socket.receive_json(), 3)
                self.assertEqual(event["type"], "no_speech")
                self.assertEqual(event["utterance"], 3)
                await socket.send_json({"type": "commit"})
                await asyncio.sleep(.05)
                self.assertEqual(len(recognizer.calls), 3)

                await socket.send_bytes(b"x")
                event = await socket.receive_json()
                self.assertEqual(event["type"], "error")
                await socket.close()
                for _ in range(30):
                    if worker.stt is None:
                        break
                    await asyncio.sleep(.02)
                self.assertIsNone(worker.stt)


if __name__ == "__main__":
    unittest.main()
