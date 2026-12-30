"""Prefetch the TRELLIS wrapper's public BiRefNet model into its offline cache."""
import importlib.util
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('downloads', ROOT / 'scripts/install-assistant-models.py')
downloads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(downloads)
repo = 'ZhengPeng7/BiRefNet'
r = requests.get(f'https://huggingface.co/api/models/{repo}?blobs=true', timeout=30)
r.raise_for_status()
data = r.json()
cache = Path('C:/Users/YOUR_NAME/AppData/Local/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/models/birefnet/models--ZhengPeng7--BiRefNet')
for entry in data['siblings']:
    if entry['rfilename'] in {'config.json', 'BiRefNet_config.py', 'birefnet.py', 'model.safetensors'}:
        downloads.download_file(repo, data['sha'], entry, cache / 'snapshots' / data['sha'] / entry['rfilename'])
(cache / 'refs').mkdir(parents=True, exist_ok=True)
(cache / 'refs/main').write_text(data['sha'])
print('BiRefNet verified and cached for offline use.', flush=True)
