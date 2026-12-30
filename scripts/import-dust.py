"""Import the verified Q5_K_M model and its image projector into managed Ollama."""
import hashlib
import json
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
base = 'http://127.0.0.1:11437'
files = {}
manifest = json.loads((ROOT / 'outputs/3d-install/dust-research-v1-9b-GGUF.json').read_text())
for name in ['dust-research-v1-9b.Q5_K_M.gguf', 'dust-research-v1-9b.mmproj-Q8_0.gguf']:
    path = ROOT / 'runtime/3d-models/dust' / name
    expected = next(x['lfs']['sha256'] for x in manifest['siblings'] if x['rfilename'] == name)
    with path.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    assert digest == expected, 'Dust checksum mismatch'
    sha = 'sha256:' + digest
    if requests.head(base + '/api/blobs/' + sha, timeout=10).status_code != 200:
        print('Importing', name, flush=True)
        with path.open('rb') as source:
            response = requests.post(base + '/api/blobs/' + sha, data=source, timeout=600)
            response.raise_for_status()
    files[name] = sha
for model, selected in [('simoai-dust:9b-q5_k_m', files),
    ('simoai-dust:9b-q5_k_m-text', {k:v for k,v in files.items() if 'mmproj' not in k})]:
    r = requests.post(base + '/api/create', json={'model': model, 'files': selected,
        'parameters': {'temperature': 0, 'num_ctx': 16384, 'num_predict': 12000}, 'stream': False}, timeout=600)
    r.raise_for_status()
    print(model, r.text, flush=True)
    if r.json().get('error'):
        raise RuntimeError(r.json()['error'])
