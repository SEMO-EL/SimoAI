import { createWriteStream } from "node:fs";
import { mkdir as makeDirectory } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const version = process.env.OLLAMA_RUNTIME_VERSION || "0.18.3";
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid runtime version.");
const directory = fileURLToPath(new URL(`../runtime/download-${version}/`, import.meta.url));
await makeDirectory(directory, { recursive: true });
const releaseUrl = `https://github.com/ollama/ollama/releases/download/v${version}`;
const filename = "ollama-windows-amd64.zip";
const sums = await (await fetch(`${releaseUrl}/sha256sum.txt`)).text();
const expected = sums.split("\n").find((line) => line.trim().endsWith(filename))?.split(/\s+/)[0];
if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("Official checksum was not available.");
const response = await fetch(`${releaseUrl}/${filename}`);
if (!response.ok) throw new Error(`Download failed: ${response.status}`);
const hash = createHash("sha256"); let received = 0; let previous = -1;
const total = Number(response.headers.get("content-length"));
const progress = new Transform({ transform(chunk, encoding, callback) {
  hash.update(chunk); received += chunk.length;
  const percent = Math.floor(received / total * 10) * 10;
  if (percent !== previous) { console.log(`Official Ollama runtime: ${percent}%`); previous = percent; }
  callback(null, chunk);
} });
await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(`${directory}${filename}`));
if (hash.digest("hex") !== expected) throw new Error("Downloaded runtime checksum did not match.");
console.log("Official runtime downloaded and SHA-256 verified.");
