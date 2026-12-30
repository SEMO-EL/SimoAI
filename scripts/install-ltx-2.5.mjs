import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { LTX_FILES } from "../src/ltx.js";

const root = process.env.COMFYUI_SHARED_MODELS || join(process.env.LOCALAPPDATA || "", "Comfy-Desktop", "ComfyUI-Shared", "models");
if (!root || !process.env.LOCALAPPDATA && !process.env.COMFYUI_SHARED_MODELS) throw new Error("Set LOCALAPPDATA or COMFYUI_SHARED_MODELS to your ComfyUI shared model directory.");

const python = process.env.SIMOAI_PYTHON || join(process.env.LOCALAPPDATA || "", "Comfy-Desktop", "ComfyUI-Installs", "ComfyUI", "ComfyUI", ".venv", "Scripts", "python.exe");
const token = await getToken(python);
const whoami = await fetch("https://huggingface.co/api/whoami-v2", { headers: { Authorization: `Bearer ${token}` } });
if (!whoami.ok) throw new Error("The saved Hugging Face login is not valid. Run hf auth login and try again.");
await whoami.body?.cancel();

for (const entry of LTX_FILES) await download(entry);
console.log("LTX-2.5 ComfyUI files installed.");

async function getToken(interpreter) {
  return new Promise((resolve, reject) => {
    const child = spawn(interpreter, ["-c", "from huggingface_hub import get_token; print(get_token() or '')"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.once("error", () => reject(new Error("Could not read the saved Hugging Face login. Check the ComfyUI Python installation.")));
    child.once("close", (code) => {
      const value = output.trim();
      if (code !== 0 || !value) reject(new Error("No Hugging Face login was found. Run hf auth login first."));
      else resolve(value);
    });
  });
}

async function download({ file, folder }) {
  const url = `https://huggingface.co/Lightricks/LTX-2.5/resolve/main/${folder}/${file}`;
  const target = join(root, folder, file);
  const partial = `${target}.part`;
  await mkdir(dirname(target), { recursive: true });
  const head = await fetch(url, { method: "HEAD", headers: { Authorization: `Bearer ${token}` }, redirect: "follow" });
  if (head.status === 401 || head.status === 403) throw new Error(`Hugging Face denied access to ${file}. Confirm the model agreement is accepted for this account.`);
  if (!head.ok) throw new Error(`Could not inspect ${file}: HTTP ${head.status}`);
  const expected = Number(head.headers.get("content-length"));
  await head.body?.cancel();
  if (!Number.isSafeInteger(expected) || expected < 1) throw new Error(`Hugging Face did not report a valid size for ${file}.`);
  try {
    if ((await stat(target)).size === expected) {
      console.log(`Already installed: ${file}`);
      return;
    }
  } catch {}

  for (let attempt = 1; attempt <= 4; attempt++) {
    let offset = 0;
    try { offset = (await stat(partial)).size; } catch {}
    if (offset > expected) { await unlink(partial); offset = 0; }
    if (offset === expected) {
      await rename(partial, target);
      console.log(`Verified and installed: ${file}`);
      return;
    }

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, ...(offset ? { Range: `bytes=${offset}-` } : {}) },
      redirect: "follow"
    });
    if (response.status === 401 || response.status === 403) throw new Error(`Hugging Face denied access to ${file}. Confirm the model agreement is accepted for this account.`);
    if (offset && response.status !== 206) {
      await response.body?.cancel();
      await unlink(partial).catch(() => {});
      offset = 0;
      continue;
    }
    if (!(response.ok || response.status === 206) || !response.body) throw new Error(`Download failed for ${file}: HTTP ${response.status}`);

    let received = offset;
    let lastReport = Date.now();
    const progress = new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (Date.now() - lastReport >= 5000) {
          console.log(`${file}: ${(received / 1e9).toFixed(2)} / ${(expected / 1e9).toFixed(2)} GB`);
          lastReport = Date.now();
        }
        controller.enqueue(chunk);
      }
    });
    try {
      await pipeline(Readable.fromWeb(response.body.pipeThrough(progress)), createWriteStream(partial, { flags: offset ? "a" : "w" }));
      const actual = (await stat(partial)).size;
      if (actual !== expected) throw new Error(`Downloaded ${actual} of ${expected} bytes.`);
      await rename(partial, target);
      console.log(`Installed: ${file} (${(expected / 1e9).toFixed(2)} GB)`);
      return;
    } catch (error) {
      console.error(`${file}: attempt ${attempt}/4 stopped at ${(received / 1e9).toFixed(2)} GB: ${error.message}`);
      if (attempt === 4) throw error;
    }
  }
}
