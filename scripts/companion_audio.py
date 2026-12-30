"""Desktop voice capture, playback and interruption."""
import asyncio
from collections import deque
import math
from queue import Empty, Full, Queue
from threading import Lock
import time

import numpy as np
import sounddevice as sd


RATE = 24000
BLOCK = 960
IDLE_SECONDS = 120
ECHO_WINDOW = 0.65


def rms(samples):
    return math.sqrt(float(np.dot(samples, samples)) / len(samples)) if len(samples) else 0


def remove_echo(data, reference):
    """Reduce mic audio that matches a recent speaker frame, allowing for device delay."""
    samples = np.frombuffer(data, dtype="<f4")
    speaker = np.frombuffer(reference, dtype="<f4")
    if len(speaker) < len(samples) or rms(samples) < 0.012:
        return data
    # Search at a lower resolution, then refine the alignment before subtraction.
    stride = 4
    query = samples[::stride]
    coarse = speaker[::stride]
    power = np.dot(query, query)
    if power <= 0:
        return data
    squares = np.concatenate(([0.0], np.cumsum(coarse * coarse, dtype=np.float64)))
    energies = squares[len(query):] - squares[:-len(query)]
    matches = np.correlate(coarse, query, mode="valid")
    scores = matches * matches / np.maximum(energies * power, 0.00001)
    offset = int(np.argmax(scores)) * stride
    best = None
    strength = 0.0
    sample_power = np.dot(samples, samples)
    for index in range(max(0, offset - 3), min(len(speaker) - len(samples), offset + 3) + 1):
        candidate = speaker[index:index + len(samples)]
        energy = np.dot(candidate, candidate)
        if energy <= 0.00001:
            continue
        similarity = np.dot(samples, candidate)
        score = similarity ** 2 / (energy * sample_power)
        if score > strength:
            strength = score
            best = candidate * (similarity / energy)
    return (samples - best).astype("<f4").tobytes() if strength >= 0.36 else data


class Playback:
    def __init__(self, events):
        self.events = events
        self.pending = bytearray()
        self.recent = deque(maxlen=320)
        self.lock = Lock()
        self.stream = None
        self.audible_until = 0.0
        self.last_level = 0.0
        self.latency = 0.1

    def push(self, data):
        with self.lock:
            self.pending.extend(data)
        if self.stream is None:
            self.stream = sd.RawOutputStream(samplerate=RATE, channels=1, dtype="float32", callback=self.fill)
            self.latency = self.stream.latency
            self.stream.start()

    def fill(self, output, frames, timing, status):
        now = time.monotonic()
        with self.lock:
            count = min(len(self.pending), frames * 4) // 4 * 4
            chunk = bytes(self.pending[:count])
            del self.pending[:count]
            if count:
                self.audible_until = now + self.latency + frames / RATE + 0.06
            played = chunk + bytes(frames * 4 - count)
            self.recent.append((now, played))
        output[:] = played
        if now - self.last_level >= 0.055:
            self.last_level = now
            volume = rms(np.frombuffer(played, dtype="<f4"))
            self.events.put(("level", ("Speaking", min(1, volume * 9))))

    def reference(self, now):
        with self.lock:
            while self.recent and self.recent[0][0] < now - ECHO_WINDOW:
                self.recent.popleft()
            return b"".join(data for _, data in self.recent)

    def drained(self, now):
        with self.lock:
            return len(self.pending) < 4 and now >= self.audible_until

    def stop(self):
        if self.stream is not None:
            stream, self.stream = self.stream, None
            try:
                stream.abort()
            finally:
                stream.close()
        with self.lock:
            self.pending.clear()


class VoiceSession:
    def __init__(self, socket, events, receive):
        self.socket = socket
        self.events = events
        self.receive = receive
        self.playback = Playback(events)
        self.noise = 0.005
        self.lead_in = deque(maxlen=5)
        self.candidates = deque(maxlen=4)
        self.silence = 0
        self.speech = False
        self.waiting = self.audio_started = self.reply_done = False
        self.turn = None
        self.deadline = time.monotonic() + IDLE_SECONDS

    def state(self, label):
        self.events.put(("state", label))

    def listening(self, now):
        self.playback.stop()
        self.waiting = self.audio_started = self.reply_done = False
        self.turn = None
        self.deadline = now + IDLE_SECONDS
        self.candidates.clear()
        self.lead_in.clear()
        self.state("Listening")

    async def start_speech(self, now, interrupt):
        frames = list(self.lead_in)
        self.playback.stop()
        self.waiting = self.audio_started = self.reply_done = False
        self.turn = None
        self.speech = True
        self.silence = 0
        self.deadline = now + 55
        self.state("Listening")
        if interrupt:
            self.events.put(("level", ("Listening", 0.75)))
        await self.socket.send_json({"type": "speech_start"})
        for frame in frames:
            await self.socket.send_bytes(frame)

    async def microphone_frame(self, data, now):
        if self.reply_done and self.playback.drained(now):
            self.listening(now)
        if now >= self.deadline and not self.speech:
            if self.waiting and self.turn is None:
                self.listening(now)
            elif self.waiting:
                raise RuntimeError("Voice reply timed out. Try again.")
            else:
                return False

        if self.waiting and self.turn is None:
            return True

        interrupt = self.waiting
        reference = self.playback.reference(now)
        if reference:
            data = remove_echo(data, reference)
        volume = rms(np.frombuffer(data, dtype="<f4"))

        if self.speech:
            self.events.put(("level", ("Listening", min(1, volume * 9))))
            await self.socket.send_bytes(data)
            self.silence = self.silence + 1 if volume < max(0.009, self.noise * 1.8) else 0
            if self.silence >= 17 or now >= self.deadline:
                self.speech = False
                self.waiting = True
                self.deadline = now + 6
                self.state("Thinking")
                await self.socket.send_json({"type": "speech_end"})
                await self.socket.send_json({"type": "commit"})
            return True

        threshold = max(0.030, self.noise * 3.6 + 0.006) if interrupt else max(0.013, self.noise * 2.8)
        loud = volume >= threshold
        self.candidates.append(loud)
        if interrupt:
            # Keep the onset of the interruption without forwarding the previous reply's tail.
            if not any(self.candidates):
                self.lead_in.clear()
            elif loud or self.lead_in:
                self.lead_in.append(data)
        else:
            self.lead_in.append(data)
            self.events.put(("level", ("Listening", min(1, volume * 9))))
            if not loud and not reference:
                self.noise = self.noise * 0.97 + volume * 0.03
        # Three of four 40 ms frames during playback. A short click cannot take over.
        if loud and sum(self.candidates) >= (3 if interrupt else 2):
            await self.start_speech(now, interrupt)
            self.candidates.clear()
            self.lead_in.clear()
        return True

    async def read_replies(self):
        while True:
            event = await self.receive(self.socket)
            if isinstance(event, bytes):
                if self.audio_started:
                    self.playback.push(event)
                continue
            kind = event.get("type")
            if kind == "no_speech":
                self.listening(time.monotonic())
                continue
            if not self.waiting:
                continue
            if kind == "user":
                self.turn = event["turn"]
                self.deadline = time.monotonic() + 110
            elif kind == "audio_start" and self.turn is not None and event.get("turn") == self.turn:
                self.audio_started = True
                self.state("Speaking")
            elif kind == "reply_done" and self.turn is not None and event.get("turn") == self.turn:
                self.audio_started = False
                self.reply_done = True
            elif kind == "state" and self.turn is not None and event.get("state") == "searching":
                self.state("Searching")

    async def run(self):
        loop = asyncio.get_running_loop()
        blocks = Queue(maxsize=16)
        available = asyncio.Event()

        def on_audio(data, frames, timing, status):
            try:
                blocks.put_nowait(bytes(data))
                loop.call_soon_threadsafe(available.set)
            except Full:
                pass

        async def read_mic():
            while True:
                available.clear()
                try:
                    data = blocks.get_nowait()
                except Empty:
                    await asyncio.wait_for(available.wait(), timeout=3)
                    continue
                if not await self.microphone_frame(data, time.monotonic()):
                    return

        self.state("Listening")
        try:
            with sd.RawInputStream(samplerate=RATE, blocksize=BLOCK, channels=1, dtype="float32", callback=on_audio):
                tasks = (asyncio.create_task(read_mic()), asyncio.create_task(self.read_replies()))
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done:
                        task.result()
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        finally:
            self.playback.stop()
