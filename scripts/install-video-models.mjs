import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { VIDEO_MODELS, modelFilename } from "../src/video-models.js";

const root = process.env.COMFYUI_SHARED_MODELS || join(process.env.LOCALAPPDATA || "", "Comfy-Desktop", "ComfyUI-Shared", "models");
const statusPath = new URL("../outputs/video-install-status.json", import.meta.url);
const selected = process.argv.slice(2);
const ids = selected.length ? selected : Object.keys(VIDEO_MODELS);
for (const id of ids) if (!VIDEO_MODELS[id]) throw new Error(`Unknown video model: ${id}`);
const status = { active: true, pid: process.pid, root, models: ids, updatedAt: Date.now(), files: {}, errors: [] };
const metadata = new Map();
let saving = Promise.resolve();
function save() {
  status.updatedAt = Date.now();
  const snapshot = JSON.stringify(status, null, 2);
  saving = saving.then(() => writeFile(statusPath, snapshot));
  return saving;
}
const abort = new AbortController();
process.once("SIGINT", () => abort.abort(new Error("Installation stopped; partial files can resume.")));
process.once("SIGTERM", () => abort.abort(new Error("Installation stopped; partial files can resume.")));

async function getMetadata(repo) {
  if (!metadata.has(repo)) metadata.set(repo, (async () => {
    const response = await fetch(`https://huggingface.co/api/models/${repo}?blobs=true`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Could not inspect ${repo}: HTTP ${response.status}`);
    const data = await response.json();
    if (data.gated) throw new Error(`${repo} now requires authentication; this installer only uses public files.`);
    return data;
  })());
  return metadata.get(repo);
}

async function digest(path, remote) {
  const hash = createHash(remote.lfs?.sha256 ? "sha256" : "sha1");
  if (!remote.lfs?.sha256) hash.update(`blob ${remote.size}\0`);
  for await (const chunk of createReadStream(path)) { abort.signal.throwIfAborted(); hash.update(chunk); }
  return hash.digest("hex");
}

async function install(id, entry) {
  const filename = entry.file || modelFilename(entry);
  const key = `${id}/${entry.key}`;
  const target = join(root, entry.folder, filename);
  const partial = `${target}.part`;
  await mkdir(dirname(target), { recursive: true });
  for (const existing of entry.existing || []) {
    if (await stat(join(root, entry.folder, existing)).then((s) => s.size > 1000000, () => false)) {
      status.files[key] = { filename: existing, stage: "installed", reused: true };
      console.log(`Reusing ${existing}`); await save(); return;
    }
  }
  const repo = await getMetadata(entry.repo);
  const remote = repo.siblings.find((s) => s.rfilename === entry.path);
  if (!remote?.size || !(remote.lfs?.sha256 || remote.blobId)) throw new Error(`No size/checksum for ${entry.repo}/${entry.path}`);
  const checksum = remote.lfs?.sha256 || remote.blobId;
  const expected = remote.size;
  status.files[key] = { filename, stage: "checking", received: 0, total: expected };
  const state = status.files[key];
  await save();
  if (await stat(target).then((s) => s.size === expected, () => false)) {
    if (await digest(target, remote) === checksum) {
      state.received = expected; state.stage = "installed";
      console.log(`Verified existing: ${filename}`); await save(); return;
    }
    throw new Error(`${filename} exists but its checksum does not match. Existing file was preserved.`);
  }
  const url = `https://huggingface.co/${entry.repo}/resolve/${repo.sha}/${entry.path}`;
  for (let attempt = 1; attempt <= 8; attempt++) {
    abort.signal.throwIfAborted();
    let offset = await stat(partial).then((s) => s.size, () => 0);
    if (offset > expected) throw new Error(`${filename}.part is larger than expected; it was preserved.`);
    try {
      if (offset < expected) {
        state.stage = "downloading"; state.received = offset; await save();
        const response = await fetch(url, {
          headers: offset ? { Range: `bytes=${offset}-` } : {},
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6 * 60 * 60 * 1000)])
        });
        if (response.status === 401 || response.status === 403) throw new Error(`${filename} denied anonymous access: HTTP ${response.status}`);
        if (offset && response.status !== 206) throw new Error(`${filename}: server did not honor resume; partial download was preserved.`);
        if (!response.ok || !response.body) throw new Error(`${filename}: HTTP ${response.status}`);
        if (offset && !response.headers.get("content-range")?.startsWith(`bytes ${offset}-`)) throw new Error(`${filename}: incorrect resume range.`);
        let last = Date.now();
        const progress = new Transform({ transform(chunk, _, callback) {
          state.received += chunk.length;
          if (Date.now() - last >= 15000) {
            last = Date.now(); console.log(`${filename}: ${(state.received / 1e9).toFixed(2)} / ${(expected / 1e9).toFixed(2)} GB`); void save();
          }
          callback(null, chunk);
        } });
        await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(partial, { flags: offset ? "a" : "w" }), { signal: abort.signal });
      }
      if ((await stat(partial)).size !== expected) throw new Error(`${filename}: incomplete transfer`);
      state.stage = "verifying"; await save();
      console.log(`Checking ${remote.lfs?.sha256 ? "SHA-256" : "Git blob checksum"}: ${filename}`);
      if (await digest(partial, remote) !== checksum) {
        const corrupt = `${partial}.checksum-failed-${Date.now()}`;
        await rename(partial, corrupt);
        throw new Error(`${filename}: checksum mismatch; invalid bytes quarantined.`);
      }
      await rename(partial, target);
      state.stage = "installed"; state.received = expected; await save();
      console.log(`Installed: ${filename}`); return;
    } catch (error) {
      if (abort.signal.aborted || attempt === 8 || /anonymous access|honor resume|incorrect resume/.test(error.message)) throw error;
      console.log(`Retry ${attempt}/8: ${filename}: ${error.message}`);
      await delay(Math.min(30000, attempt * 2000), undefined, { signal: abort.signal });
    }
  }
}

await mkdir(new URL("../outputs/", import.meta.url), { recursive: true });
await save();
const heartbeat = setInterval(() => { void save(); }, 10000);
heartbeat.unref();
const queue = ids.flatMap((id) => VIDEO_MODELS[id].files.map((entry) => ({ id, entry })));
async function worker() {
  for (let item; (item = queue.shift());) {
    try { await install(item.id, item.entry); }
    catch (error) {
      status.errors.push({ model: item.id, file: modelFilename(item.entry), error: error.message });
      const state = status.files[`${item.id}/${item.entry.key}`];
      if (state) { state.stage = "error"; state.error = error.message; }
      console.error(error.message); await save();
      if (abort.signal.aborted) return;
    }
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
clearInterval(heartbeat);
status.active = false; await save();
console.log(status.errors.length ? `Installation ended with ${status.errors.length} errors.` : "All requested video files installed and checksums verified.");
if (status.errors.length) process.exitCode = 1;
