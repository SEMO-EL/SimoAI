# Local 3D Studio

Open `http://localhost:3000/3d.html`, or use **3D** in the chat header.

- **Dust Research v1 9B, Q5_K_M:** text to editable Sand3D designs, or one to four object images to 3D. Image inputs replace the text description. Best for furniture, props, CAD-like parts and simple objects; less reliable for characters. Download GLB and the generated Python source. Weights: Sandflow, CC BY-NC 4.0; GGUF quantization: mradermacher.
- **Microsoft TRELLIS.2 4B:** one image to a mesh, optionally with PBR textures. Automatic background removal uses the public BiRefNet model (444 MB); disable it for an existing transparent cutout. Start with 512 resolution on a 16 GB GPU; 1024 cascade uses more time and memory. DINOv3 is an internal conditioning model, not a separate chat model.

Models and previews stay on this PC. Outputs are saved under `outputs/3d/<uuid>/`. The workspace remembers completed objects and can reconnect to its current queued job after a page refresh. Jobs share SimoAI's existing serial queue; end a voice conversation before starting generation. Cancel interrupts only the job's own ComfyUI prompt or Dust executor.

Dust uses the installed modern Ollama executable on loopback port 11437 with its own `runtime/dust-ollama` model store. This avoids incompatible manifest/blob cleanup by the older coding runtime. The text alias shares the weights and skips loading the image projector. The model unloads after generation. The managed server starts and stops with SimoAI.

Generated Sand3D code passes Sandflow's static policy and runs in its confined executor, with a four-minute execution timeout and 6 GB memory limit. On Windows this uses policy checks, restricted imports/audit hooks and a Windows Job Object; it is not a VM. The executor is installed separately from ComfyUI and uses pinned Python, bpy and Sand3D versions.

Install/recovery scripts (run from the project folder using ComfyUI's Python):

1. `scripts/install-3d-models.py`: resumable, checksum-verified Dust and TRELLIS model weights.
2. `scripts/dust-execute.py --setup`: pinned, isolated Sand3D executor.
3. `scripts/import-dust.py`: register both Dust aliases in its running managed Ollama service. The imported model and image projector are checksum-verified before registration.
4. `scripts/install-3d-background.py`: verified BiRefNet weights and model code in the wrapper's offline cache.

TRELLIS custom nodes: `PozzettiAndrea/ComfyUI-TRELLIS2`, plus GeometryPack in ComfyUI's custom nodes. Their isolated environments keep their CUDA/PyTorch packages separate from the host ComfyUI environment. DINO weights belong in ComfyUI's `models/dinov3/model.safetensors`; the user-approved official file was SHA256-verified before copying. TRELLIS weights are under `models/trellis2/`.

Three.js is installed separately under `runtime/three`; only its JavaScript modules are served locally. No CDN is required for the viewport.

TRELLIS mesh processing remeshes before simplifying to 500,000 target faces, preserves small components and uses six-digit vertex welding. Direct simplification to 100,000 faces was shown to erase a valid tabletop surface: the decoder's raw mesh retained it, while the old export did not. The same-input comparison is recorded in `outputs/3d-diagnostics/comparison.json`. Remeshing restored the tabletop and reduced boundary edges substantially; the tested asset still has small open/non-manifold edges and is not certified watertight for printing.
