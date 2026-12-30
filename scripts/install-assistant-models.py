"""Install selected public memory and Z-Image models with resumable verified ranges."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import shutil
import time

import requests

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs/model-update-2026-12-08"
COMFY = Path("C:/Users/YOUR_NAME/AppData/Local/Comfy-Desktop/ComfyUI-Shared/models")
REPOS = {
    "Qwen/Qwen3-Embedding-0.6B": ROOT / "runtime/memory-models/embedding",
    "Qwen/Qwen3-Reranker-0.6B": ROOT / "runtime/memory-models/reranker",
    "Comfy-Org/Z-Image-Turbo": COMFY,
}
ZFILES = {
    "split_files/diffusion_models/z_image_turbo_nvfp4.safetensors": "diffusion_models/z_image_turbo_nvfp4.safetensors",
    "split_files/text_encoders/qwen_3_4b_fp4_mixed.safetensors": "text_encoders/qwen_3_4b_fp4_mixed.safetensors",
    "split_files/vae/ae.safetensors": "vae/ae.safetensors",
}


def download_file(repo, revision, entry, target, url_override=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    size = entry["size"]
    checksum = entry.get("lfs", {}).get("sha256") or entry.get("blobId")
    if not checksum:
        raise ValueError("No checksum for " + entry["rfilename"])
    def verify(path):
        digest = hashlib.sha256() if entry.get("lfs") else hashlib.sha1()
        if not entry.get("lfs"):
            digest.update(f"blob {size}\0".encode())
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
                digest.update(chunk)
        return path.stat().st_size == size and digest.hexdigest() == checksum
    if target.exists():
        if verify(target):
            print("Verified existing", target.name, flush=True)
            return
        raise ValueError("Existing file differs and was preserved: " + str(target))
    parts = ROOT / "runtime/assistant-downloads" / hashlib.sha256((repo + revision + entry["rfilename"]).encode()).hexdigest()[:16]
    parts.mkdir(parents=True, exist_ok=True)
    url = url_override or f"https://huggingface.co/{repo}/resolve/{revision}/{entry['rfilename']}"
    chunk_size = 32 * 1024 * 1024
    spans = [(start, min(start + chunk_size, size) - 1) for start in range(0, size, chunk_size)]
    def fetch(span):
        start, end = span
        path = parts / str(start)
        if path.exists() and path.stat().st_size == end - start + 1:
            return path
        for attempt in range(6):
            try:
                with requests.get(url + f"?simoai_range={start}", headers={"Range": f"bytes={start}-{end}"}, stream=True, timeout=(15, 45)) as response:
                    response.raise_for_status()
                    if response.status_code == 206:
                        assert response.headers["Content-Range"] == f"bytes {start}-{end}/{size}"
                    else:
                        assert start == 0 and end == size - 1
                    with path.open("wb") as output:
                        for chunk in response.iter_content(1024 * 1024):
                            output.write(chunk)
                assert path.stat().st_size == end - start + 1
                return path
            except Exception:
                if attempt == 5:
                    raise
                time.sleep(attempt + 1)
    complete = 0
    print("Downloading", target.name, round(size / 1e9, 3), "GB", flush=True)
    with ThreadPoolExecutor(max_workers=24) as pool:
        for future in as_completed([pool.submit(fetch, span) for span in spans]):
            complete += future.result().stat().st_size
            if size > 100_000_000:
                print(target.name, round(100 * complete / size), "%", flush=True)
    partial = target.with_name(target.name + ".part")
    with partial.open("wb") as output:
        for start, _ in spans:
            with (parts / str(start)).open("rb") as source:
                shutil.copyfileobj(source, output, 1024 * 1024)
    if not verify(partial):
        raise ValueError("Checkpoint checksum failed: " + target.name)
    partial.replace(target)
    for part in parts.iterdir():
        part.unlink()
    parts.rmdir()
    print("Installed and checksum verified", target.name, flush=True)


if __name__ == "__main__":
    for repo, destination in REPOS.items():
        response = requests.get("https://huggingface.co/api/models/" + repo + "?blobs=true", timeout=30)
        response.raise_for_status()
        metadata = response.json()
        assert not metadata.get("gated"), "Expected public model weights"
        (OUT / (repo.replace("/", "--") + ".json")).write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        for entry in metadata["siblings"]:
            name = entry["rfilename"]
            if repo.startswith("Comfy-Org"):
                if name not in ZFILES:
                    continue
                target = destination / ZFILES[name]
            else:
                if "/" in name or not name.endswith((".json", ".safetensors", ".txt", ".jinja")) or name == "README.md":
                    continue
                target = destination / name
            download_file(repo, metadata["sha"], entry, target)
    print("Selected memory and image checkpoints installed", flush=True)
    
