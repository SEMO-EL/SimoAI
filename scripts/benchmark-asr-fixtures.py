"""Prepare reproducible public and synthetic speech for local ASR comparison."""
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import pyarrow.parquet as parquet
import requests
import soundfile as sf
from kokoro_onnx import Kokoro
from scipy.signal import resample_poly


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs/benchmarks/asr-2026-12-08"
AUDIO = OUT / "audio"
AUDIO.mkdir(exist_ok=True, parents=True)
cases = []


def download(url, target):
    if not target.exists():
        response = requests.get(url, timeout=90)
        response.raise_for_status()
        target.write_bytes(response.content)
    return target


def add(identifier, samples, rate, text, language, category, source, command=None):
    if samples.ndim > 1:
        samples = samples.mean(axis=1)
    samples = resample_poly(samples, 16000, rate).astype(np.float32) if rate != 16000 else samples.astype(np.float32)
    target = AUDIO / (identifier + ".wav")
    sf.write(target, samples, 16000, subtype="FLOAT")
    cases.append({"id": identifier, "path": str(target), "text": text, "language": language,
                  "category": category, "source": source, "command": command,
                  "seconds": len(samples) / 16000,
                  "sha256": hashlib.sha256(target.read_bytes()).hexdigest()})


samples = json.loads((OUT / "cohere-samples.json").read_text(encoding="utf-8"))
for sample in samples["samples"]:
    if sample["language"] not in ["en", "fr", "ar"]:
        continue
    url = "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/5c711e69110b7a9759876fe2e1ad4d831ab7bdc8/tests/" + sample["audio"]
    target = download(url, AUDIO / Path(sample["audio"]).name)
    assert hashlib.sha256(target.read_bytes()).hexdigest() == sample["audio_sha256"]
    audio, rate = sf.read(target, dtype="float32")
    add(sample["sample_id"], audio, rate, sample["reference"], sample["language"], "human-fleurs", url)

url = "https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy/resolve/main/clean/validation-00000-of-00001.parquet"
target = download(url, OUT / "librispeech.parquet")
assert hashlib.sha256(target.read_bytes()).hexdigest() == "4e69a06fa5edc90921e5e7e39a7084881f8b3ed9c805c574f4f39c6fde27c603"
for index, row in enumerate(parquet.read_table(target).slice(0, 6).to_pylist()):
    audio, rate = sf.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32")
    add("librispeech-" + str(index), audio, rate, row["text"], "en", "human-librispeech", url)

options = ort.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1
directory = ROOT / "runtime/voice-models/kokoro"
session = ort.InferenceSession(str(directory / "kokoro-v1.0.onnx"), sess_options=options, providers=["CPUExecutionProvider"])
tts = Kokoro.from_session(session, str(directory / "voices-v1.0.bin"))
commands = [
    ("en", "af_heart", "Open Claude.", "claude"),
    ("en", "am_michael", "Open Chat GPT, please.", "chatgpt"),
    ("en", "bf_emma", "Open Chrome and go to YouTube.", "youtube"),
    ("en", "bm_george", "Open Spotify.", "spotify"),
    ("en", "af_bella", "Open File Explorer.", "explorer"),
    ("en", "af_heart", "Open sound settings.", "sound"),
    ("fr", "ff_siwis", "Ouvre les paramètres Windows.", "settings"),
    ("fr", "ff_siwis", "Va sur YouTube.", "youtube"),
    ("fr", "ff_siwis", "Ouvre la calculatrice.", "calculator"),
    ("fr", "ff_siwis", "Ouvre Spotify.", "spotify"),
]
for index, (language, voice, text, command) in enumerate(commands):
    audio, rate = tts.create(text, voice=voice, lang="fr-fr" if language == "fr" else "en-gb" if voice.startswith("b") else "en-us")
    add("command-" + str(index), np.asarray(audio), rate, text, language, "synthetic-command", "Kokoro " + voice, command)

generator = np.random.default_rng(42)
clean = list(cases)
for case in clean:
    if case["language"] == "ar":
        continue
    if case["category"] == "human-librispeech" and case["id"] not in ["librispeech-0", "librispeech-1"]:
        continue
    audio, rate = sf.read(case["path"], dtype="float32")
    noise = generator.normal(size=len(audio)).astype(np.float32)
    noise *= np.sqrt(np.mean(audio ** 2) / (10 ** (10 / 10) * np.mean(noise ** 2)))
    add(case["id"] + "-noise", np.clip(audio + noise, -1, 1), rate, case["text"], case["language"],
        case["category"] + "-noise10dB", case["source"], case["command"])

add("silence", np.zeros(16000 * 3), 16000, "", "en", "non-speech", "generated zero samples")
add("noise-only", generator.normal(0, 0.015, 16000 * 3), 16000, "", "en", "non-speech", "seed 42 Gaussian noise")
(OUT / "fixtures.json").write_text(json.dumps(cases, indent=2, ensure_ascii=False), encoding="utf-8")
print(json.dumps({"clips": len(cases), "seconds": sum(case["seconds"] for case in cases), "categories": sorted(set(case["category"] for case in cases))}), flush=True)
