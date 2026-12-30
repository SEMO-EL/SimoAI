"""Regression checks for speaking over the desktop mascot."""
import asyncio
from pathlib import Path
from queue import Queue
import sys
import time
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import companion_audio as audio


class Socket:
    def __init__(self):
        self.commands = []
        self.frames = []
        self.replies = asyncio.Queue()

    async def send_json(self, command):
        self.commands.append(command["type"])

    async def send_bytes(self, frame):
        self.frames.append(frame)


class Speakers:
    latency = 0.08

    def __init__(self, callback, **_):
        self.callback = callback
        self.aborted = False
        self.closed = False

    def start(self):
        pass

    def abort(self):
        self.aborted = True

    def close(self):
        self.closed = True


class BargeIn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.events = Queue()
        self.socket = Socket()
        self.session = audio.VoiceSession(self.socket, self.events, lambda ws: ws.replies.get())
        self.receiver = asyncio.create_task(self.session.read_replies())
        self.addAsyncCleanup(self.close_receiver)
        self.substitute = patch.object(audio.sd, "RawOutputStream", Speakers)
        self.substitute.start()
        self.addCleanup(self.substitute.stop)
        self.rng = np.random.default_rng(41)

    async def close_receiver(self):
        self.receiver.cancel()
        await asyncio.gather(self.receiver, return_exceptions=True)
        self.session.playback.stop()

    def signal(self, blocks, volume):
        return self.rng.normal(0, volume, audio.BLOCK * blocks).astype("<f4")

    async def server_speaks(self, turn, samples):
        self.session.waiting = True
        for event in ({"type": "user", "turn": turn}, {"type": "audio_start", "turn": turn}, samples.tobytes()):
            self.socket.replies.put_nowait(event)
        await asyncio.sleep(0)
        stream = self.session.playback.stream
        self.assertIsNotNone(stream)
        return stream

    async def test_ignores_room_noise_tap_and_delayed_echo_during_playback(self):
        speaker_signal = self.signal(9, 0.22)
        stream = await self.server_speaks(1, speaker_signal)
        stream.callback(bytearray(audio.BLOCK * 8 * 4), audio.BLOCK * 8, None, None)
        now = time.monotonic()
        for idx in range(5):
            echo = speaker_signal[236 + idx * audio.BLOCK:236 + (idx + 1) * audio.BLOCK] * 0.55
            noise = self.signal(1, .005 if idx != 2 else .085)
            await self.session.microphone_frame((echo + noise).tobytes(), now + idx * .04)
        self.assertEqual(self.socket.commands, [])
        self.assertEqual(self.socket.frames, [])
        self.assertFalse(stream.aborted)

    async def test_stops_audio_and_preserves_first_words_and_next_reply(self):
        stream = await self.server_speaks(1, self.signal(4, .2))
        now = time.monotonic()
        onset = [self.signal(1, .07).tobytes() for _ in range(3)]
        for idx, frame in enumerate(onset):
            await self.session.microphone_frame(frame, now + idx * .04)
        self.assertTrue(stream.aborted)
        self.assertTrue(stream.closed)
        self.assertEqual(self.socket.commands, ["speech_start"])
        self.assertEqual(self.socket.frames[:3], onset)
        self.socket.replies.put_nowait(b"stale reply bytes")
        self.socket.replies.put_nowait({"type": "reply_done", "turn": 1, "interrupted": True})
        await asyncio.sleep(0)
        self.assertIsNone(self.session.playback.stream)

        silence = bytes(audio.BLOCK * 4)
        for idx in range(17):
            await self.session.microphone_frame(silence, now + .12 + idx * .04)
        self.assertEqual(self.socket.commands, ["speech_start", "speech_end", "commit"])
        follow_up = await self.server_speaks(3, self.signal(1, .1))
        self.assertIsNot(follow_up, stream)
        self.assertEqual(self.session.turn, 3)


if __name__ == "__main__":
    unittest.main()
