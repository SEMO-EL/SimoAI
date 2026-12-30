"""Resume the full public checkpoint with validated HTTP ranges and SHA-256."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import shutil
import time

import requests

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "runtime/asr-benchmark-models/models--CohereLabs--cohere-transcribe-2.0"
REVISION = "48365bd792a8542f8a833ee468c261106a9dc80d"
DIGEST = "fa297096a0ca09110b7d21c89a8987ed5e8bfbd377809221dd45f0da11319e30"
SIZE = 4294823566
URL = "https://huggingface.co/CohereLabs/cohere-transcribe-2.0/resolve/" + REVISION + "/model.safetensors"
PARTIAL = BASE / "blobs" / (DIGEST + ".incomplete")
TARGET = BASE / "snapshots" / REVISION / "model.safetensors"
PARTS = ROOT / "runtime/asr-benchmark-models/full-download-parts"
PARTS.mkdir(exist_ok=True)
prefix = PARTIAL.stat().st_size if PARTIAL.exists() else 0
CHUNK = 32 * 1024 * 1024
total = prefix


def fetch_span(span):
    start, end = span
    path = PARTS / (str(start) + ".part")
    length = end - start + 1
    if path.exists() and path.stat().st_size == length:
        return path, length
    for attempt in range(5):
        try:
            with requests.get(URL + "?range=" + str(start), headers={"Range": f"bytes={start}-{end}"},
                              stream=True, timeout=(15, 30)) as response:
                response.raise_for_status()
                assert response.status_code == 206
                assert response.headers["Content-Range"] == f"bytes {start}-{end}/{SIZE}"
                with path.open("wb") as output:
                    for chunk in response.iter_content(1024 * 1024):
                        output.write(chunk)
            assert path.stat().st_size == length
            return path, length
        except Exception:
            if attempt == 4:
                raise
            time.sleep(attempt + 1)


spans = [(start, min(start + CHUNK, SIZE) - 1) for start in range(prefix, SIZE, CHUNK)]
print("Resuming", prefix, "of", SIZE, "bytes", flush=True)
with ThreadPoolExecutor(max_workers=8) as pool:
    futures = [pool.submit(fetch_span, span) for span in spans]
    for future in as_completed(futures):
        _, length = future.result()
        total += length
        print(json.dumps({"downloaded_gb": round(total / 1e9, 3), "total_gb": round(SIZE / 1e9, 3)}), flush=True)

with TARGET.open("wb") as output:
    if prefix:
        with PARTIAL.open("rb") as source:
            shutil.copyfileobj(source, output, length=1024 * 1024)
    for start, _ in spans:
        with (PARTS / (str(start) + ".part")).open("rb") as source:
            shutil.copyfileobj(source, output, length=1024 * 1024)
assert TARGET.stat().st_size == SIZE
digest = hashlib.sha256()
with TARGET.open("rb") as source:
    for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
        digest.update(chunk)
assert digest.hexdigest() == DIGEST
print("Full checkpoint SHA-256 verified", flush=True)
