"""Bridge to Sandflow's policy-checked, confined Sand3D executor."""
import importlib.util
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
os.environ['DUST_EXEC_HOME'] = str(ROOT / 'runtime/dust-executor')
spec = importlib.util.spec_from_file_location('dust_execute', ROOT / 'runtime/comfyui-dust/execute/__init__.py',
    submodule_search_locations=[str(ROOT / 'runtime/comfyui-dust/execute')])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)

if sys.argv[1] == '--setup':
    print(module.env.interpreter(print), flush=True)
else:
    job = Path(sys.argv[1]).resolve()
    if job.parent != (ROOT / 'outputs/3d').resolve():
        raise ValueError('Invalid 3D job directory')
    result = module.execute((job / 'program.py').read_text(encoding='utf-8'), form='auto',
        timeout=240, memory_mb=6144, progress=lambda text: print(text, flush=True))
    (job / 'execution.json').write_text(json.dumps({'ok': result.ok, 'status': result.status,
        'error': result.error, 'seconds': result.seconds, 'log': result.log}), encoding='utf-8')
    if not result.ok:
        raise RuntimeError(str(result.error) + '\n' + result.log[-3000:])
    if not result.glb or result.glb[:4] != b'glTF':
        raise ValueError('Executor returned an invalid GLB')
    (job / 'model.glb').write_bytes(result.glb)
    print('GLB ready', len(result.glb), flush=True)
