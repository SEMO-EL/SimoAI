import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = join(root, "runtime", "voice-models", "hub");
const metadata = new Map();
async function install(repo, revision, filename) {
  const key = repo + "@" + revision;
  if (!metadata.has(key)) {
    const response = await fetch("https://huggingface.co/api/models/" + repo + "/revision/" + revision + "?blobs=true", { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error("Could not inspect " + repo + ": " + response.status);
    const data = await response.json();
    if (data.gated) throw new Error(repo + " requires login. This installation uses public weights.");
    metadata.set(key, data);
  }
  const data = metadata.get(key);
  const remote = data.siblings.find((item) => item.rfilename === filename);
  if (!remote?.size || !(remote.lfs?.sha256 || remote.blobId)) throw new Error("Missing size or checksum: " + filename);
  const directory = join(cache, "models--" + repo.replaceAll("/", "--"));
  const target = join(directory, "snapshots", data.sha, filename);
  const partial = target + ".part";
  await mkdir(dirname(target), { recursive: true });
  if (revision === "main") {
    await mkdir(join(directory, "refs"), { recursive: true });
    await writeFile(join(directory, "refs", "main"), data.sha);
  }
  if (await stat(target).then((s) => s.size === remote.size, () => false)) {
    console.log("Already downloaded: " + filename); return;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      let offset = await stat(partial).then((s) => s.size, () => 0);
      if (offset < remote.size) {
        console.log("Downloading " + repo + "/" + filename + " (" + Math.round(remote.size / 1e6) + " MB)");
        let reported = -1;
        while (offset < remote.size) {
          const end = Math.min(remote.size - 1, offset + 32 * 1024 * 1024 - 1);
          const url = "https://huggingface.co/" + repo + "/resolve/" + data.sha + "/" + filename + "?download=true&simoai=" + Date.now();
          const response = await fetch(url, { headers: { Range: "bytes=" + offset + "-" + end }, signal: AbortSignal.timeout(60000) });
          if (response.status !== 206 || response.headers.get("content-range") !== "bytes " + offset + "-" + end + "/" + remote.size) throw new Error("Download did not honor resume: " + response.status);
          await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { flags: offset ? "a" : "w" }));
          offset = (await stat(partial)).size;
          const percent = Math.floor(offset / remote.size * 10) * 10;
          if (percent > reported) { reported = percent; console.log(percent + "% " + filename); }
        }
      }
      if ((await stat(partial)).size !== remote.size) throw new Error("Downloaded size differs.");
      const hash = createHash(remote.lfs?.sha256 ? "sha256" : "sha1");
      if (!remote.lfs?.sha256) hash.update("blob " + remote.size + "\0");
      for await (const chunk of createReadStream(partial)) hash.update(chunk);
      if (hash.digest("hex") !== (remote.lfs?.sha256 || remote.blobId)) throw new Error("Checksum mismatch: " + filename);
      await rename(partial, target);
      console.log("Verified " + filename);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      console.log("Retrying: " + error.message);
    }
  }
}

for (const filename of ["config.json", "model.safetensors", "generation_config.json", "processor_config.json",
  "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "chat_template.jinja",
  "alignment_tokenizer/tokenizer.json", "alignment_tokenizer/tokenizer_config.json"]) {
  await install("CohereLabs/cohere-transcribe-2.0", "48365bd792a8542f8a833ee468c261106a9dc80d", filename);
}
const releaseResponse = await fetch("https://api.github.com/repos/thewh1teagle/kokoro-onnx/releases/tags/model-files-v1.1");
if (!releaseResponse.ok) throw new Error("Could not inspect official Kokoro assets.");
const release = await releaseResponse.json();
for (const filename of ["kokoro-v1.0.onnx", "voices-v1.0.bin"]) {
  const asset = release.assets.find((entry) => entry.name === filename);
  if (!asset?.digest?.startsWith("sha256:")) throw new Error("Kokoro asset checksum unavailable.");
  const directory = join(root, "runtime/voice-models/kokoro");
  await mkdir(directory, { recursive: true });
  const target = join(directory, filename);
  const partial = target + ".part";
  let path = target;
  if (!await stat(target).then((s) => s.size === asset.size, () => false)) {
    path = partial;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const offset = await stat(partial).then((s) => s.size, () => 0);
        if (offset < asset.size) {
          console.log("Downloading Kokoro " + filename);
          const response = await fetch(asset.browser_download_url + "?simoai=" + Date.now(), {
            headers: offset ? { Range: "bytes=" + offset + "-" } : {},
            signal: AbortSignal.timeout(180000)
          });
          if (!response.ok || (offset && response.status !== 206)) throw new Error("Kokoro download could not resume.");
          await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { flags: offset ? "a" : "w" }));
        }
        if ((await stat(partial)).size !== asset.size) throw new Error("Kokoro file size differs.");
        break;
      } catch (error) { if (attempt === 3) throw error; console.log("Retrying Kokoro: " + error.message); }
    }
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if ("sha256:" + hash.digest("hex") !== asset.digest) throw new Error("Kokoro checksum mismatch: " + filename);
  if (path === partial) await rename(partial, target);
  console.log("Verified Kokoro " + filename);
}
console.log("All speech model files downloaded and verified.");
