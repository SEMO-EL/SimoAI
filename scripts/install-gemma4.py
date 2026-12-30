"""Public Ollama registry installation with verified resumable 32 MiB chunks."""
import hashlib
import importlib.util
import json
from pathlib import Path
import mmap
import requests

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('assistant_downloads', ROOT/'scripts/install-assistant-models.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
manifest_path=ROOT/'outputs/model-update-2026-12-08/gemma_manifest.json'
manifest=json.loads(manifest_path.read_text())
blobs=Path('C:/Users/YOUR_NAME/.ollama/models/blobs')
chunk_size=32*1024*1024
layers=[*manifest['layers'],manifest['config']]
for layer in layers:
    digest=layer['digest']
    target=blobs/digest.replace(':','-')
    entry={'rfilename':digest,'size':layer['size'],'lfs':{'sha256':digest.split(':')[1]}}
    parts=ROOT/'runtime/assistant-downloads'/hashlib.sha256(('ollama/library/gemma4'+'12b'+digest).encode()).hexdigest()[:16]
    old=target.with_name(target.name+'-partial')
    if layer['size']>1_000_000_000 and old.exists() and not target.exists():
        parts.mkdir(parents=True,exist_ok=True)
        count=0
        with old.open('rb') as source:
            mapping=mmap.mmap(source.fileno(),0,access=mmap.ACCESS_READ)
            for start in range(0,layer['size'],chunk_size):
                end=min(start+chunk_size,layer['size'])
                part=parts/str(start)
                if part.exists() and part.stat().st_size==end-start:continue
                # Reject preallocated gaps and incomplete stream tails. Final SHA-256
                # remains authoritative; no salvaged file is installed without it.
                if all(mapping[max(off,min(off+65536,end)-4096):min(off+65536,end)].strip(b'\0') for off in range(start,end,65536)):
                    part.write_bytes(mapping[start:end]);count+=1
            mapping.close()
        print('Reused',count,'complete chunks from interrupted download',flush=True)
    installer.download_file('ollama/library/gemma4','12b',entry,target,url_override='https://registry.ollama.ai/v2/library/gemma4/blobs/'+digest)
# Register using Ollama itself after every blob has passed its published checksum.
r=requests.post('http://127.0.0.1:11435/api/pull',json={'model':'gemma4:12b','stream':False},timeout=120)
r.raise_for_status()
if r.json().get('error'):raise RuntimeError(r.json()['error'])
print('Gemma 4 verified and registered',r.json(),flush=True)
