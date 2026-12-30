import { spawn } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createWriteStream } from "node:fs";
import net from "node:net";

let managedComfyUI;
let comfyStarting;
let comfyMonitor;
let stoppingComfy = false;
let lastComfyError = "";

export async function localComfyStatus() {
  const url = process.env.COMFYUI_BASE_URL || "http://127.0.0.1:8188";
  try {
    const response = await fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(1500) });
    const data = response.ok ? await response.json() : {};
    const connected = Boolean(data.system && data.devices);
    if (connected) lastComfyError = "";
    return { connected, starting: Boolean(managedComfyUI) && !connected, managed: Boolean(managedComfyUI), url, error: lastComfyError };
  } catch {
    return { connected: false, starting: Boolean(managedComfyUI), managed: Boolean(managedComfyUI), url, error: lastComfyError };
  }
}

async function portIsOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = (open) => { socket.destroy(); resolve(open); };
    socket.setTimeout(700, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export async function startLocalComfyUI() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return;
  if (process.env.COMFYUI_BASE_URL && !/^http:\/\/(127\.0\.0\.1|localhost):8188\/?$/.test(process.env.COMFYUI_BASE_URL)) return;
  stoppingComfy = false;
  if (!comfyMonitor) {
    comfyMonitor = setInterval(() => { if (!stoppingComfy) void startLocalComfyUI(); }, 15000);
    comfyMonitor.unref();
  }
  if (comfyStarting) return comfyStarting;
  comfyStarting = launchComfyUI().finally(() => { comfyStarting = undefined; });
  return comfyStarting;
}

async function launchComfyUI() {
  if (managedComfyUI && managedComfyUI.exitCode === null) return;
  if ((await localComfyStatus()).connected) return;
  if (await portIsOpen(8188)) {
    lastComfyError = "Port 8188 is occupied but ComfyUI is not ready yet.";
    return;
  }

  const installDir = process.env.COMFYUI_INSTALL_DIR || join(process.env.LOCALAPPDATA, "Comfy-Desktop", "ComfyUI-Installs", "ComfyUI", "ComfyUI");
  const python = process.env.COMFYUI_PYTHON || join(installDir, ".venv", "Scripts", "python.exe");
  let main = join(installDir, "main.py");
  try { await access(main); } catch { main = join(installDir, "ComfyUI", "main.py"); }
  const config = process.env.COMFYUI_MODELS_CONFIG || fileURLToPath(new URL("../config/comfy-models.yaml", import.meta.url));
  try { await Promise.all([access(python), access(main), access(config)]); }
  catch {
    lastComfyError = "ComfyUI's Python, main.py, or shared model configuration was not found.";
    console.warn("ComfyUI auto-start skipped: installation or shared model config was not found.");
    return;
  }

  const log = createWriteStream(fileURLToPath(new URL("../outputs/comfyui-runtime.log", import.meta.url)), { flags: "a" });
  log.on("error", () => {});
  const runtimeTemp = fileURLToPath(new URL("../outputs/", import.meta.url));
  const comfyData = join(runtimeTemp, "comfyui");
  const output = join(comfyData, "output");
  const input = join(comfyData, "input");
  const temp = join(comfyData, "temp");
  const user = join(comfyData, "user");
  await Promise.all([mkdir(output, { recursive: true }), mkdir(input, { recursive: true }), mkdir(temp, { recursive: true }), mkdir(user, { recursive: true })]);
  let child;
  try {
    child = spawn(python, [main, "--listen", "127.0.0.1", "--port", "8188", "--extra-model-paths-config", config, "--output-directory", output, "--input-directory", input, "--temp-directory", temp, "--user-directory", user, "--database-url", `sqlite:///${join(comfyData, "simoai.db").replaceAll("\\", "/")}`, "--disable-auto-launch", "--reserve-vram", "1", "--cache-none"], {
      cwd: installDir,
      windowsHide: true,
      env: { ...process.env, TEMP: runtimeTemp, TMP: runtimeTemp, TMPDIR: runtimeTemp, HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", TORCHDYNAMO_DISABLE: "1" },
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    log.end();
    console.warn(`Could not start ComfyUI: ${error.message}`);
    return;
  }
  managedComfyUI = child;
  let startupError = "";
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.stderr.on("data", (chunk) => {
    const failure = chunk.toString().match(/ImportError: DLL load failed[^\r\n]*/);
    if (failure) startupError = failure[0];
  });
  child.once("exit", (code) => {
    log.end();
    if (managedComfyUI === child) managedComfyUI = undefined;
    if (!stoppingComfy && code) lastComfyError = startupError || `ComfyUI stopped (exit ${code}). See outputs/comfyui-runtime.log.`;
  });
  child.on("error", (error) => { lastComfyError = error.message; console.warn(`ComfyUI process error: ${error.message}`); });
  console.log("Started SimoAI-managed ComfyUI; waiting for its model service in the background.");
  void (async () => {
    for (let attempt = 0; attempt < 600 && managedComfyUI === child && child.exitCode === null; attempt++) {
      try {
        const response = await fetch("http://127.0.0.1:8188/system_stats", { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          console.log("SimoAI's local ComfyUI is ready on port 8188.");
          return;
        }
      } catch {}
      await delay(1000);
    }
    if (managedComfyUI === child && child.exitCode === null) console.warn("ComfyUI is still starting or unavailable. See outputs/comfyui-runtime.log.");
  })();
}

export async function waitForLocalComfyUI(signal, report = () => {}) {
  await startLocalComfyUI();
  if (!managedComfyUI || (await localComfyStatus()).connected) return;
  const deadline = Date.now() + 120000;
  let previousStage;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if ((await localComfyStatus()).connected) return;
    const stage = lastComfyError ? "Retrying ComfyUI after a startup failure" : "Starting ComfyUI on port 8188";
    if (stage !== previousStage) { report(stage); previousStage = stage; }
    await delay(1000, undefined, { signal });
  }
  throw new Error(lastComfyError
    ? `ComfyUI could not start after retrying: ${lastComfyError} See outputs/comfyui-runtime.log.`
    : "ComfyUI did not become ready within two minutes. Check outputs/comfyui-runtime.log.");
}

export async function stopLocalComfyUI() {
  stoppingComfy = true;
  clearInterval(comfyMonitor);
  comfyMonitor = undefined;
  const child = managedComfyUI;
  if (!child || child.exitCode !== null) return;
  managedComfyUI = undefined;
  if (process.platform === "win32") {
    await new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", resolve);
      killer.once("exit", resolve);
    });
    return;
  }
  await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 4000);
    child.once("exit", () => { clearTimeout(timeout); resolve(); });
    child.kill();
  });
}

export async function startLocalOllama() {
  if (process.env.OLLAMA_BASE_URL || process.platform !== "win32" || !process.env.LOCALAPPDATA) return;
  await startOllamaInstance(11435, "cuda_v12");
  if (!process.env.GEMMA_OLLAMA_BASE_URL) await startOllamaInstance(11436, "cuda_v13");
  if (!process.env.DUST_OLLAMA_BASE_URL) await startOllamaInstance(11437, "cuda_v13");
}

async function startOllamaInstance(port, backend) {
  const url = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(1000) });
    if (response.ok) return;
  } catch {}
  let executable = process.env.SIMOAI_OLLAMA_EXE || (port === 11435 ? fileURLToPath(new URL("../runtime/ollama-0.18.3/ollama.exe", import.meta.url)) : join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe"));
  try { await access(executable); }
  catch { executable = join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe"); }
  try { await access(executable); } catch { return; }
  const libraryDir = join(dirname(executable), "lib", "ollama");
  const cudaDir = join(libraryDir, backend);
  const environment = { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_FLASH_ATTENTION: "0", OLLAMA_VULKAN: "0", OLLAMA_LLM_LIBRARY: backend, OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_NUM_PARALLEL: "1" };
  // New Ollama manifests are incompatible with the old coder runtime's blob pruning.
  // Keep Dust's store private so restarting the coder cannot remove its model files.
  if (port === 11437) {
    environment.OLLAMA_MODELS = fileURLToPath(new URL("../runtime/dust-ollama", import.meta.url));
    environment.OLLAMA_FLASH_ATTENTION = "1";
  }
  try {
    await access(join(cudaDir, "ggml-cuda.dll"));
    environment.GGML_BACKEND_PATH = join(cudaDir, "ggml-cuda.dll");
    environment.PATH = `${cudaDir};${libraryDir};${process.env.PATH || ""}`;
  } catch {}
  // Blackwell MoE models can fail during flash-attention warmup in Ollama.
  // A dedicated instance keeps this compatibility setting scoped to SimoAI.
  let child;
  const log = createWriteStream(fileURLToPath(new URL(port === 11437 ? "../outputs/ollama-dust-runtime.log" : port === 11436 ? "../outputs/ollama-gemma-runtime.log" : "../outputs/ollama-runtime.log", import.meta.url)), { flags: "a" });
  log.on("error", () => {});
  try {
    child = spawn(executable, ["serve"], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: environment
    });
  } catch {
    log.end();
    console.warn("Could not launch Ollama automatically. Start it with OLLAMA_HOST=127.0.0.1:11435 and OLLAMA_FLASH_ATTENTION=0.");
    return;
  }
  let error;
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once("exit", () => log.end());
  child.on("error", (value) => { error = value; });
  process.once("exit", () => child.kill());
  for (let attempt = 0; attempt < 90; attempt++) {
    if (error || child.exitCode !== null) break;
    try {
      const response = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) { console.log(`SimoAI's local Ollama is ready on port ${port} (${backend}).`); return; }
    } catch {}
    await delay(500);
  }
  child.kill();
  console.warn("Could not start the SimoAI Ollama instance. Check that Ollama is installed.");
}
