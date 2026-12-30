# SimoAI

I asked an AI for a blue circle and got an office scene. SimoAI is my answer: it splits a request into jobs and picks a suitable local tool for each one.

## Who did what

- **Mohamed ElOmari:** the idea of splitting jobs between tools, the choice of features, and testing on my own PC.
- **OpenAI Codex:** wrote the code from my direction.

**[Open the recorded demo](https://semo-el.github.io/SimoAI/)**: the real interface with answers saved from my PC. No AI runs on that page. `node scripts/build-demo.mjs` builds it from `public/` and `demo/`.

[Watch it answer a real request, and see how it was built](https://semo-el.github.io/Portfolio_V6/#simoai).

This copy holds the application code only. The AI models are separate downloads with their own licences. It was built for one Windows PC with a 16 GB graphics card, so the paths marked `YOUR_NAME` need changing before the setup scripts can run.

## What it is

SimoAI is a local assistant with Qwen3 Auto routing, Qwen3-Coder, Gemma vision, PDF reading, Qwen-Image 2.1 and FLUX image generation, plus LTX-2.3, Wan 14B LightX2V, Kandinsky 5 Lite and Wan 5B video generation. Each conversation keeps its own model and generation settings.

Select **Voice** in the chat header or the microphone next to Attach, choose a character, and select **Start talking**. Allow microphone access in Chrome. The six starter characters are Nora, Miles, Emma, Theo, Maya and Élise. Each has a voice, personality, preferred language, conversation model and separate history. Use **New character** to create a profile or **Edit character** to change its name and personality. Choose from 28 American/British English voices and one French voice, with Qwen3 8B, Qwen3 14B or Gemma 3 12B answering. Cohere Transcribe 2 Full transcribes each spoken phrase locally on the GPU after a pause, and Kokoro-82M generates speech on the CPU. The selected character supplies the recognition language (English or French). Recognition stays loaded across turns and cancels an unfinished transcript when you interrupt. The voice orb shows loading, listening, thinking, speaking and muted states. Interrupt by speaking or pressing Interrupt. Voice mode handles spoken conversation; media generation and file tasks use the main chat.

The first voice connection loads the models. Subsequent turns keep them loaded for quicker responses. Closing voice stops microphone capture, cancels pending speech, unloads the voice chat model and releases recognition GPU memory. End voice before starting a generation. Quit SimoAI also stops its managed voice service. Voice installation uses **scripts/install-voice.ps1**, with public downloads and checksums, and an isolated Python environment under **runtime/voice**. The service binds to localhost on port 11437 and the browser connects through SimoAI on port 3000. Installed speech weights run offline. Voice settings stay on this device.

## Run it

```powershell
cd C:\path\to\simo-ai
node src/server.js
```

Open `http://localhost:3000` in your browser. On this Windows PC, SimoAI starts its own Ollama instance on port 11435 using the installed models in `C:\Users\YOUR_NAME\.ollama`. The ordinary Ollama instance on port 11434 is independent.

The portable Ollama v0.18.3 runtime in `runtime/ollama-0.18.3` uses CUDA 12 and disables flash attention for compatibility with the RTX 5060 Ti. This avoids GPU loading failures observed with v0.35.0 during testing. It is separate from the ordinary installation and was downloaded from the official release and verified against its SHA-256 checksum. Qwen3-Coder was verified using CUDA with GPU/RAM offloading.

The SimoAI desktop shortcut starts the local ComfyUI installation automatically on port 8188. Opening the shortcut again checks its services even when SimoAI is already running. SimoAI also checks its model service every 15 seconds and restarts it after an unexpected exit. The chat opens while ComfyUI initializes. SimoAI-managed ComfyUI uses a separate user directory and database under `outputs/comfyui`, avoiding a database collision with Comfy Desktop. **Quit SimoAI** stops the entire managed ComfyUI process tree; a separately running ComfyUI instance is reused without taking ownership of it. Startup output is saved to `outputs/comfyui-runtime.log` and `outputs/simoai-runtime{,.err}.log`.

## Providers and models

- **Demo** works without setup.
- **Auto** uses Qwen3 14B to plan up to six tasks across chat, coding, vision, images, videos, diagrams and motion graphics. It prefers installed LTX-2.3 for video, then Wan 14B for image animation or Kandinsky Lite for text-only clips, with Wan 5B as a fallback. Combined requests get separate written and media results. Completed results appear immediately and survive later task failures or cancellation. Image dependencies are explicit: an unrelated generated still is not automatically used as the video's first frame.
- **Ollama** runs chat models locally. Selecting a chat model enables Ollama automatically; Demo and OpenAI-compatible remain available as explicit provider choices.
- **Qwen3-Coder 30B** handles coding tasks. Its roughly 19 GB Q4 model uses GPU and system RAM on a 16 GB graphics card. The application uses an 8192-token context rather than allocating the full advertised model context. On Windows, its GPU placement is capped at 32 layers with a 128-token batch, leaving room for the compute graph and desktop instead of overflowing dedicated video memory. Benchmark timings in the saved report used automatic placement before this tuning.
- **OpenAI-compatible** uses a Chat Completions-compatible API.
- **Gemma 3 12B** can inspect image attachments.
- **Qwen-Image 2.1** creates images through ComfyUI and is the default image specialist in Auto mode.
- **FLUX.1 Schnell** creates images through a connected local ComfyUI installation.
- **LTX-2.3 Distilled 1.1** creates text-to-video and image-to-video with synchronized audio. It uses a Q4_K_S GGUF transformer through ComfyUI-GGUF, a public FP4 Gemma encoder, separate connectors and VAEs. Fast and Balanced use the trained eight-step schedule; Detail adds a latent 2x upscale and three refinement steps. Its 22B transformer uses GPU/CPU offloading on a 16 GB graphics card. Start with Fast and a 2-second clip.
- **Wan 2.2 14B LightX2V** animates one reference image using a four-step, CFG=1, Euler/Simple workflow with shift 5. The high- and low-noise experts run two steps each without resetting the intermediate noise. The NVFP4/MXFP8 weights use native ComfyUI quantization on Blackwell, with matching rank-64 correction LoRAs to reduce quantization error. This image-only variant does not accept a text-only request.
- **Kandinsky 5 Lite** creates text-only video using its 2B 16-step distilled checkpoint with CFG=1. It uses ComfyUI's native Kandinsky support, an FP8 Qwen2.5-VL encoder, CLIP-L and the Hunyuan video VAE. Image animation is provided by the other video models.
- **Wan 2.2 TI2V 5B** remains available as a lighter video option. Attach one PNG/JPEG/WebP reference image and describe its motion, or select **Animate** on a generated image.

Video settings offer Fast, Balanced and Detail presets. The new models retain their trained step counts while presets change resolution; LTX Detail also adds refinement. Wan 5B keeps its existing 20/24/30-step presets. Resolution is limited by total pixel area and a 25.6-million pixel-frame budget, so longer clips use smaller dimensions. The default is about 2 seconds; 3 and 5 seconds remain available at 24 fps. Reference images can retain their aspect ratio, or use a landscape, portrait or square frame. Seeds and negative prompts are configurable and saved per conversation. Complex character motion and manga panels can still distort.

In **Auto**, you can specify a model, preset, duration and frame for each clip in the prompt. Try “Animate the attached picture with Wan 14B on Fast for 3 seconds in portrait. Make the camera slowly push in.” You can also ask Auto to create a picture first and then animate it. Prompt settings apply to the requested clip and any omitted settings come from the conversation. LTX-2.3, Wan 14B and Wan 5B can animate a reference image. Kandinsky 5 Lite accepts text-to-video requests.

Optional prompt expansion is off by default. It uses Gemma to inspect a reference image, or Qwen3 to refine text-only video prompts, keeping the original request alongside the expansion. The prompt and seed are available under each video's details. If enhancement is unavailable, generation uses the original prompt and displays that fact. These presets tune the existing 5B workflow; they do not install or claim to run Wan's larger 14B weights.

Wan's text encoder uses ComfyUI's default device selection, allowing GPU encoding and automatic CPU offload when the diffusion model needs memory. It is no longer forced to run the entire encoding stage on the CPU.

The new video models use public model downloads without account credentials. `node scripts/install-video-models.mjs` installs all three; pass `ltx-2.3`, `wan2.2-i2v-14b`, or `kandinsky-5-lite` to install only one. On this PC, use the actual `%LOCALAPPDATA%` or set `COMFYUI_SHARED_MODELS` explicitly. Downloads resume `.part` files and verify published checksums before installing weights. Existing Wan text encoders are reused. Progress is recorded in `outputs/video-install-status.json` and shown in the sidebar. The application never labels an absent file as an active download. The gated LTX-2.5 entry is replaced in the model menu, and existing chats selecting it migrate to LTX-2.3 without deleting messages. The previously removed 80B coder is no longer in the menu.

For simple geometry and shape animations, Auto uses Qwen3 to describe a constrained scene and Pillow/PyAV to draw it locally, without executing model-generated code. This preserves exact colors and readable formula labels, and avoids diffusion for tasks such as a dot growing into a circle. The renderer supports circles, rectangles, lines, text, scaling, translation and fading; it is not a general animation engine. Outputs are labeled Diagram renderer or Motion graphics. The renderer uses the existing ComfyUI Python environment, or `SIMOAI_PYTHON` when set. Its files are stored under `outputs/media`; SimoAI-managed ComfyUI uses `outputs/comfyui/{input,temp,output}` for writable media. Older SimoAI generations in ComfyUI's original output folder remain readable. Unique filenames and non-cacheable media responses prevent reused output names serving stale previews.

Requests share one GPU queue. Ollama models unload after use, and unused ComfyUI models are released before chat and after generation when ComfyUI's queue is empty. The UI shows generation stages and supports stopping a request. Jobs survive page refreshes while the server remains running; a server restart ends their availability. Only SimoAI's own ComfyUI prompt is cancelled.

Wan 2.2 requires these files in ComfyUI's shared model folders:

- `models/diffusion_models/wan2.2_ti2v_5B_fp16_simoai.safetensors` (about 9.31 GiB)
- `models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled_simoai.safetensors` (about 6.27 GiB)
- `models/vae/wan2.2_vae.safetensors` (about 1.31 GiB)

The official [ComfyUI Wan 2.2 template](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/video_wan2_2_5B_ti2v.json) contains download links and setup details. SimoAI prefers the verified `_simoai` model copies; standard filenames are supported as a fallback. Restart ComfyUI after adding model files.

PDF files are processed locally in the browser with PDF.js. Up to 50 pages / 50000 characters of selectable text are extracted. The first five pages are also rendered for vision. Auto routes scanned PDFs to Gemma; manual text-only models report when vision is required.

History and attachments are saved in IndexedDB, with migration from the previous local-storage format. Clearing browser site data deletes local history. Export conversations as Markdown using the download icon. Assistant Markdown is rendered with Marked and sanitized with DOMPurify; KaTeX formats formulas with trusted HTML disabled, and code blocks have copy buttons. Lucide provides the UI icons. Browser library files are bundled under `public/vendor`, so the UI does not need a CDN.

## Interface and companion

The interface uses a dark HUD theme with an animated SVG intelligence core. **Motion** in the top bar turns decorative animation off and saves the preference; the operating system's reduced-motion setting is also respected. The font and visual assets are bundled locally.

New conversation titles are generated from the first user message by **Qwen3 0.6B**. Title jobs use CPU inference with a 2K context, share SimoAI's request queue, and unload after finishing. Voice conversation titles wait until the call ends. Manually renamed chats are never overwritten by a late title result. Titles and pending job IDs are saved in browser history; a short first-message title is retained if naming fails. `TITLE_MODEL` can override the helper model. To install it separately in PowerShell while SimoAI is running:

```powershell
$env:OLLAMA_HOST="127.0.0.1:11435"
ollama pull qwen3:0.6b
```

On Windows, **Companion** opens a small robot mascot above other apps. The SimoAI desktop shortcut opens it on launch. Drag it to a corner and click it to open the full page in Chrome. Press **Ctrl+Space** to start voice and press it again to stop. The mascot's screen reacts to your voice and its spoken replies. Speak while SimoAI is answering to interrupt and continue the same call. The mascot requires sustained sound above the room noise and filters matching speaker echo. Voice stays ready between questions and ends after two minutes of silence. If Windows reports that the shortcut is in use, the widget tries **Ctrl+Shift+Space**. Right-click the mascot for **Talk**, **Stop voice**, or **Close companion**.

Choose the companion’s character in the **Voice** panel. Desktop voice works while the SimoAI server is running, with or without an open browser tab. The widget uses Windows’ default microphone and speakers. Recent desktop voice turns are saved locally and appear in the character's chat history when the page opens. **Quit SimoAI** closes the widget. The pop-out button inside the browser voice panel still opens the browser's picture-in-picture voice controls.

In a voice session, say **“Open Chrome and go to YouTube”**, **“Open example dot com”**, or **“Open File Explorer.”** Say **“Open VALORANT”** to open its Riot Client shortcut. **“Open ChatGPT”** and **“Open Claude”** use the installed Windows desktop apps. Other commands open Discord, Spotify, Steam, Downloads, Calculator, Task Manager, or Windows Settings (including Sound, Wi-Fi, and Bluetooth). For Discord or Spotify in Chrome, add **“in Chrome”**. Say **“Ouvre les paramètres Windows”** or **“Va sur YouTube”** in French. Only direct spoken commands reach the launcher.

`node scripts/check-hud-ui.mjs` checks titles, motion preferences, native companion launch and desktop history import, plus browser voice docking and microphone cleanup. `node scripts/check-companion-local.mjs --headed` exercises real speech in the browser voice window.

## Environment variables

Internet access uses a local SearXNG container and a webpage reader. Each chat and voice character has **Web Off / Auto / Always**. Auto looks online when the request needs it; Always researches written answers. Sources appear below the answer and are kept in history. Ask “Search the web for the latest stable Python release and cite official sources” or paste a public webpage link. Search queries go to public search engines; fetched page text is sent to the selected chat provider. No search API key or account is needed. Pages requiring login, blocking automated reading, or relying entirely on JavaScript may be unavailable; snippet-only sources are labeled.

`powershell -ExecutionPolicy Bypass -File scripts/install-web.ps1` installs search using an existing Docker Desktop installation. SearXNG listens on loopback port 8888, starts on the first search, uses no GPU, and is limited to one CPU and 512 MB RAM. Quit SimoAI stops its search container. If SimoAI started Docker Desktop and no other containers are running, it also stops Docker Desktop. A Docker engine already running before SimoAI is left running. Use `SEARXNG_BASE_URL` to connect an independently managed search service instead.

Optional settings:

```powershell
$env:PORT="3000"
$env:OPENAI_API_KEY="your_api_key"
$env:OPENAI_BASE_URL="https://api.openai.com/v1"
$env:OPENAI_MODEL="gpt-4o-mini"
$env:OLLAMA_BASE_URL="http://localhost:11434"
$env:OLLAMA_MODEL="qwen3:14b"
$env:ROUTER_MODEL="qwen3:14b"
$env:CODER_MODEL="qwen3-coder:30b"
$env:VISION_MODEL="gemma3:12b"
node src/server.js
```

Setting `OLLAMA_BASE_URL` opts out of the managed Ollama runtime. Demo mode still works without models. The server binds to loopback only.

## Verification

`node --test` runs queue, workflow and mocked provider integration checks. `node scripts/check-ui.mjs` checks desktop/mobile UI, conversation isolation, persistence and Markdown safety using the bundled Playwright runtime and installed Chrome. `node scripts/smoke-local.mjs` runs real Auto coding and a FLUX-to-Wan generation; it uses the GPU and can take several minutes. Set `SIMOAI_TEST_URL` to choose the server for these scripts.

`node scripts/check-auto.mjs` exercises the full circle explanation/diagram/animation request using real models. `node scripts/check-plan-ui.mjs` uses that saved result to test early answers, formula rendering, playback, reload and cancellation. The latter uses isolated browser storage and does not change user conversations.

On this PC, the full circle request completed in 48.1 seconds during validation, with a 73-frame 1024x640 animation. A 49-frame 736x672 manga image-to-video test at 30 steps completed in 200.4 seconds before enabling GPU text encoding. These are individual measurements, not guarantees or matched-quality comparisons against longer, larger older videos. The manga result retains some line wobble. `outputs/auto-acceptance.json` and `outputs/wan-cpu-acceptance.json` record the prompts and results.

Repeating that Wan request with the same prompt, reference, seed, dimensions and steps after enabling GPU text encoding completed in 141.7 seconds (about 2 minutes 22 seconds). This is one sequential comparison, not a controlled repeated benchmark; disk caching and background load can affect it. The latest result is in `outputs/wan-acceptance.json` and `outputs/wan-acceptance.mp4`.

`node scripts/benchmark-coder.mjs` runs eight local JavaScript coding tasks with hidden tests. The measured September 30 run passed 52/65 test groups (80%), with 4/8 tasks fully correct. This small custom suite is not HumanEval, SWE-bench or a general coding accuracy score. See [the complete report](docs/coding-benchmark.md), including failures, timings and saved model outputs. The corrected harness was rerun against the same outputs, without giving the model another attempt.
