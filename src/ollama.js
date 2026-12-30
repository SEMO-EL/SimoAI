import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { totalmem } from "node:os";

export const OLLAMA_URL = process.env.OLLAMA_BASE_URL || (process.platform === "win32" ? "http://127.0.0.1:11435" : "http://127.0.0.1:11434");
export const GEMMA_OLLAMA_URL = process.env.GEMMA_OLLAMA_BASE_URL || (process.env.OLLAMA_BASE_URL || process.platform !== "win32" ? OLLAMA_URL : "http://127.0.0.1:11436");
export const DUST_OLLAMA_URL = process.env.DUST_OLLAMA_BASE_URL || (process.env.OLLAMA_BASE_URL || process.platform !== "win32" ? OLLAMA_URL : "http://127.0.0.1:11437");
export function ollamaEndpoint(model) { return /^gemma4(?:[:.-]|$)/i.test(String(model)) ? GEMMA_OLLAMA_URL : OLLAMA_URL; }
export const ROUTER_MODEL = process.env.ROUTER_MODEL || "qwen3:14b";
export const CODER_MODEL = process.env.CODER_MODEL || "qwen3-coder:30b";
export const VISION_MODEL = process.env.VISION_MODEL || "gemma3:12b";
export const CODER_NEXT_MODEL = "qwen3-coder-next:80b-q3_k_m";

const CODER_NEXT_BYTES = 38322487328;
const CODER_NEXT_CPU_MEMORY_BYTES = 38 * 1024 ** 3;
const CODER_NEXT_SHA256 = "b12ec74934e548b3e9cb80d05660a9a6a5af1a2aec6fbf5f9e9b4a36626aee75";
const CODER_NEXT_PATH = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "SimoAI", "Models", "Qwen3-Coder-Next-Q3_K_M.gguf")
  : "";
let coderNextVerified = false;
let coderNextImport = { active: false, stage: "", completed: 0, total: 0 };
let coderNextBlockedReason = "";

export async function coderNextStatus() {
  let downloadBytes = 0;
  try { downloadBytes = (await stat(CODER_NEXT_PATH)).size; } catch {}
  if (downloadBytes < CODER_NEXT_BYTES && process.env.LOCALAPPDATA) {
    const modelDir = join(process.env.LOCALAPPDATA, "SimoAI", "Models");
    const parts = await readdir(modelDir).catch(() => []);
    for (const name of parts.filter((entry) => /^q3km\.part\d\d$/.test(entry))) {
      try { downloadBytes += (await stat(join(modelDir, name))).size; } catch {}
    }
  }
  const ollama = await ollamaStatus();
  const installed = ollama.models.some((item) => item.name === CODER_NEXT_MODEL || item.name === `${CODER_NEXT_MODEL}:latest`);
  const blockedReason = coderNextBlockedReason || (process.platform === "win32" && totalmem() < CODER_NEXT_CPU_MEMORY_BYTES
    ? `SimoAI's Ollama backend is placing this model on system RAM, where it needs about 38 GiB. This PC has ${(totalmem() / 1024 ** 3).toFixed(1)} GiB total RAM.`
    : "");
  return {
    downloaded: downloadBytes === CODER_NEXT_BYTES && await stat(CODER_NEXT_PATH).then(() => true, () => false),
    assembling: downloadBytes === CODER_NEXT_BYTES && !await stat(CODER_NEXT_PATH).then(() => true, () => false),
    downloadBytes,
    modelBytes: CODER_NEXT_BYTES,
    runtimeAvailable: ollama.connected,
    installed,
    importing: coderNextImport.active,
    importStage: coderNextImport.stage,
    importCompleted: coderNextImport.completed,
    importTotal: coderNextImport.total,
    blockedReason
  };
}

async function verifyCoderNextFile(signal, report) {
  if (coderNextVerified) return;
  report("Verifying Q3_K_M model checksum");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(CODER_NEXT_PATH)) {
    signal?.throwIfAborted();
    hash.update(chunk);
  }
  if (hash.digest("hex") !== CODER_NEXT_SHA256) throw new Error("The Qwen3-Coder-Next download failed its SHA-256 integrity check. It was not imported.");
  coderNextVerified = true;
}

async function importCoderNext({ signal, report }) {
  if (!CODER_NEXT_PATH) throw new Error("The local model folder is unavailable on this platform.");
  const current = await coderNextStatus();
  if (!current.downloaded) throw new Error(`Qwen3-Coder-Next is still downloading (${(current.downloadBytes / 1e9).toFixed(1)} of 38.3 GB). Leave the download running, then try again.`);
  if (!current.runtimeAvailable) throw new Error("Ollama is not connected; start SimoAI again and retry the import.");
  if (current.installed) return;
  await verifyCoderNextFile(signal, report);

  report("Importing Q3_K_M into Ollama; first import may take several minutes");
  coderNextImport = { active: true, stage: "Importing local GGUF into Ollama", completed: 0, total: CODER_NEXT_BYTES };
  const digest = `sha256:${CODER_NEXT_SHA256}`;
  coderNextImport = { active: true, stage: "Uploading verified GGUF to local Ollama", completed: 0, total: CODER_NEXT_BYTES };
  try {
    const upload = createReadStream(CODER_NEXT_PATH);
    let uploadedBytes = 0;
    let reportedPercent = 0;
    upload.on("data", (chunk) => {
      uploadedBytes += chunk.length;
      const percent = Math.floor(uploadedBytes / CODER_NEXT_BYTES * 100);
      if (percent >= reportedPercent + 5) {
        reportedPercent = percent;
        coderNextImport = { ...coderNextImport, completed: uploadedBytes };
        report(`Uploading verified GGUF to Ollama: ${percent}%`);
      }
    });
    const uploadResponse = await fetch(`${OLLAMA_URL}/api/blobs/${digest}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(CODER_NEXT_BYTES) },
      body: upload,
      duplex: "half",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3 * 60 * 60 * 1000)]) : AbortSignal.timeout(3 * 60 * 60 * 1000)
    });
    if (!uploadResponse.ok) throw new Error(`Ollama could not store the verified model blob: ${await uploadResponse.text()}`);

    report("Creating Ollama model manifest from uploaded GGUF");
    coderNextImport = { active: true, stage: "Creating Ollama model manifest", completed: CODER_NEXT_BYTES, total: CODER_NEXT_BYTES };
    const response = await fetch(`${OLLAMA_URL}/api/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: CODER_NEXT_MODEL,
        files: { [basename(CODER_NEXT_PATH)]: digest },
        parameters: { num_ctx: 8192, num_predict: 4096, temperature: 0.6 },
        stream: true
      }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2 * 60 * 60 * 1000)]) : AbortSignal.timeout(2 * 60 * 60 * 1000)
    });
    if (!response.ok) throw new Error(`Ollama could not create the model: ${await response.text()}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let succeeded = false;
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = pending.split("\n");
      pending = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.status) {
          coderNextImport = { ...coderNextImport, stage: event.status };
          report(event.status);
        }
        if (event.status === "success") succeeded = true;
      }
      if (done) {
        if (pending.trim()) {
          const event = JSON.parse(pending);
          if (event.error) throw new Error(event.error);
          if (event.status === "success") succeeded = true;
        }
        break;
      }
    }
    if (!succeeded) throw new Error("Ollama ended model creation before reporting success.");
    const imported = await ollamaStatus();
    if (!imported.models.some((item) => item.name === CODER_NEXT_MODEL || item.name === `${CODER_NEXT_MODEL}:latest`)) {
      throw new Error("Ollama finished creating the model, but it is not listed as installed.");
    }
    coderNextImport = { active: false, stage: "Model imported", completed: CODER_NEXT_BYTES, total: CODER_NEXT_BYTES };
  } finally {
    coderNextImport = { ...coderNextImport, active: false };
  }
}

export async function coderNextChat(messages, { signal, report = () => {} } = {}) {
  await importCoderNext({ signal, report });
  try {
    const result = await ollamaChat(messages, CODER_NEXT_MODEL, { signal, numPredict: 4096 });
    coderNextBlockedReason = "";
    return result;
  } catch (error) {
    if (/model requires more system memory/i.test(error.message)) coderNextBlockedReason = error.message;
    throw error;
  }
}

export async function ollamaRequest(path, body, signal, endpoint = ollamaEndpoint(body?.model), onProgress) {
  const response = await fetch(`${endpoint}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout((body?.model === CODER_MODEL ? 30 : 10) * 60 * 1000)]) : AbortSignal.timeout(10000)
  });
  if (!response.ok) { const data = await response.json(); throw new Error(data.error || `Ollama returned HTTP ${response.status}`); }
  if (!response.headers.get("content-type")?.includes("ndjson")) return response.json();
  const decoder = new TextDecoder(); let pending = "", content = "", last, reported = 0;
  const consume = line => {
    if (!line.trim()) return;
    const data = JSON.parse(line); if (data.error) throw new Error(data.error);
    content += data.message?.content || data.response || ""; last = data;
    if (content.length > 1000000) throw new Error("The coding response exceeded its size limit.");
    if (onProgress && Date.now()-reported>750) { reported=Date.now();onProgress(content.length); }
  };
  for await (const chunk of response.body) { pending+=decoder.decode(chunk,{stream:true});const lines=pending.split("\n");pending=lines.pop();for(const line of lines)consume(line); }
  pending+=decoder.decode(); if(pending.trim())consume(pending);
  if (!last?.done) throw new Error("The model stream ended before completion. The previous saved version is intact.");
  return { ...last, message: { ...(last.message || {}), content } };
}

export async function ollamaStatus() {
  try {
    const data = await ollamaRequest("/api/tags");
    return { connected: true, models: data.models || [], router: ROUTER_MODEL, coder: CODER_MODEL, vision: VISION_MODEL };
  } catch (error) {
    return { connected: false, models: [], error: error.message, router: ROUTER_MODEL, coder: CODER_MODEL, vision: VISION_MODEL };
  }
}

export async function unloadOllama(signal) {
  for (const endpoint of new Set([OLLAMA_URL, GEMMA_OLLAMA_URL, DUST_OLLAMA_URL])) {
    let models;
    try { ({ models = [] } = await ollamaRequest("/api/ps", undefined, signal, endpoint)); }
    catch (error) { if (signal?.aborted || endpoint === OLLAMA_URL) throw error; continue; }
    for (const model of models) await ollamaRequest("/api/generate", { model: model.name, keep_alive: 0 }, signal, endpoint);
  }
}

export async function ollamaChat(messages, model, { signal, format, temperature = 0.6, numPredict, preserveWhitespace = false, keepAlive, onProgress } = {}) {
  // Leave room for the compute graph and Windows desktop on this 16 GB GPU.
  // Automatic placement of this MoE model can spill into shared GPU memory.
  const coderOptions = process.platform === "win32" && model === "qwen3-coder:30b"
    ? { num_gpu: 24, num_batch: 32 } : {};
  // A bounded context and immediate unload let chat and diffusion share a 16 GB GPU.
  const data = await ollamaRequest("/api/chat", {
    model,
    messages: messages.map((message) => toOllamaMessage(message, model)),
    stream: model === CODER_MODEL,
    think: false,
    keep_alive: keepAlive ?? (model === CODER_NEXT_MODEL ? "2m" : 0),
    ...(format ? { format } : {}),
    options: { num_ctx: model === CODER_MODEL ? 16384 : 8192, temperature, num_predict: numPredict ?? (model === CODER_MODEL ? 8192 : 3072), ...coderOptions }
  }, signal || new AbortController().signal, undefined, onProgress);
  const rawContent = data.message?.content;
  const content = preserveWhitespace ? rawContent : rawContent?.trim();
  if (!content?.trim()) throw new Error(`${model} returned an empty answer. Try again with a shorter request.`);
  return { provider: "ollama", model, message: { role: "assistant", content }, doneReason: data.done_reason, outputTokens: data.eval_count, ...(data.done_reason === "length" ? { warning: "This response reached its output limit and may be incomplete. Use Build Studio for file-by-file generation and continuation." } : {}) };
}

export function toOllamaMessage(message, model) {
  const role = ["system", "user", "assistant"].includes(message.role) ? message.role : "user";
  const content = String(message.content || (message.image ? "[Generated image]" : message.video ? "[Generated video]" : ""));
  const vision = supportsVision(model);
  const images = vision ? (message.attachments || []).flatMap((attachment) => {
    if (attachment.type?.startsWith("image/") && attachment.preview) return [attachment.preview];
    return attachment.pages || [];
  }).filter((image) => /^data:image\/(png|jpeg|webp);base64,/i.test(image)).slice(0, 5).map((image) => image.replace(/^data:[^;]+;base64,/, "")) : [];
  return images.length ? { role, content, images } : { role, content };
}

export function supportsVision(model) {
  const name = String(model).split("/").at(-1);
  return /^gemma[34]/.test(name) || /^qwen3\.5(?:[-:]|$)/i.test(name) || /(?:llava|vision|vl)/i.test(name);
}
