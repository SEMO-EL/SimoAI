"""Download only the selected 3D weights, resuming and verifying each file."""
import importlib.util
import json
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('downloads', ROOT / 'scripts/install-assistant-models.py')
downloads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(downloads)
COMFY = Path('C:/Users/YOUR_NAME/AppData/Local/Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/models')

def install(repo, target, names):
    response = requests.get(f'https://huggingface.co/api/models/{repo}?blobs=true', timeout=30)
    response.raise_for_status()
    data = response.json()
    for entry in data['siblings']:
        if entry['rfilename'] in names:
            downloads.download_file(repo, data['sha'], entry, target / entry['rfilename'])

install('mradermacher/dust-research-v1-9b-GGUF', ROOT / 'runtime/3d-models/dust',
        {'dust-research-v1-9b.Q5_K_M.gguf', 'dust-research-v1-9b.mmproj-Q8_0.gguf'})
response = requests.get('https://huggingface.co/microsoft/TRELLIS.2-4B/raw/main/pipeline.json', timeout=30)
response.raise_for_status()
pipeline = response.json()
names = {'pipeline.json', 'ckpts/shape_enc_next_dc_f16c32_fp16.json', 'ckpts/shape_enc_next_dc_f16c32_fp16.safetensors'}
for path in pipeline['args']['models'].values():
    if path.startswith('ckpts/'):
        names.update({path + '.json', path + '.safetensors'})
install('microsoft/TRELLIS.2-4B', COMFY / 'trellis2', names)
install('microsoft/TRELLIS-image-large', COMFY / 'trellis2',
        {'ckpts/ss_dec_conv3d_16l8_fp16.json', 'ckpts/ss_dec_conv3d_16l8_fp16.safetensors'})
print('3D weights verified.', flush=True)
