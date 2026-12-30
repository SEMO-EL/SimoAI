import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { VIDEO_MODELS } from "../src/video-models.js";

const base = process.env.SIMOAI_TEST_URL || "http://127.0.0.1:3000";
const selected = process.argv.slice(2);
for (const model of selected) if (!Object.hasOwn(VIDEO_MODELS, model)) throw new Error(`Unknown model: ${model}`);
const reference = await readFile(new URL("../outputs/wan-frame-0.png", import.meta.url));
const sourceWidth = reference.readUInt32BE(16);
const sourceHeight = reference.readUInt32BE(20);
const image = `data:image/png;base64,${reference.toString("base64")}`;
const scenery = "A small red paper sailboat drifts gently on calm blue water, soft daylight, tiny ripples around the hull. A steady close camera slowly moves forward. One continuous realistic shot. Quiet water laps softly.";
const motion = "Animate this black-and-white One Piece manga panel of Monkey D. Luffy in Gear 5. Preserve his face, pose, proportions and line art. The white steam curls drift gently, with a very slow camera push-in. Keep the lettering stable. One continuous shot, no cuts or new objects.";
const cases = [
  { id: "ltx23-text", model: "ltx-2.3", prompt: scenery },
  { id: "ltx23-image", model: "ltx-2.3", prompt: motion, image },
  { id: "wan14-image", model: "wan2.2-i2v-14b", prompt: motion, image },
  { id: "kandinsky-text", model: "kandinsky-5-lite", prompt: scenery }
].filter((entry) => !selected.length || selected.includes(entry.model));
const folder = new URL("../outputs/video-tests/", import.meta.url);
await mkdir(folder, { recursive: true });
const results = [];
const save = () => writeFile(new URL("results.json", folder), JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString(), waitingModels: cases.map((entry) => entry.model), results }, null, 2));
const deadline = Date.now() + 8 * 60 * 60 * 1000;
await save();

while (cases.length && Date.now() < deadline) {
  let test;
  for (const candidate of cases) {
    try {
      const status = await (await fetch(`${base}/api/video/status?model=${candidate.model}`)).json();
      if (status.ready) { test = candidate; break; }
    } catch {}
  }
  if (!test) { await delay(10000); continue; }
  cases.splice(cases.indexOf(test), 1);
  const started = Date.now();
  const result = { id: test.id, model: test.model, name: VIDEO_MODELS[test.model].name, prompt: test.prompt, startedAt: new Date().toISOString() };
  results.push(result); await save();
  console.log(`Testing ${test.id}`);
  try {
    const response = await fetch(`${base}/api/jobs`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "ollama", model: test.model, quality: "fast", frames: 49, width: 832, height: 480, aspect: test.image ? "source" : "fixed", ...(test.image ? { sourceWidth, sourceHeight } : {}), seed: 42, enhance: false,
        messages: [{ role: "user", content: test.prompt, attachments: test.image ? [{ name: "manga-reference.png", type: "image/png", preview: test.image }] : [] }] })
    });
    const job = await response.json();
    if (!response.ok) throw new Error(job.error || `HTTP ${response.status}`);
    result.jobId = job.id; await save();
    let stage;
    while (true) {
      await delay(2000);
      const statusResponse = await fetch(`${base}/api/jobs/${job.id}`);
      const current = await statusResponse.json();
      if (!statusResponse.ok) throw new Error(current.error || "Job status unavailable");
      if (current.stage !== stage) { stage = current.stage; console.log(`${test.id}: ${stage}`); }
      if (["error", "cancelled"].includes(current.status)) throw new Error(current.error || current.stage);
      if (current.status !== "complete") continue;
      const mediaResponse = await fetch(`${base}${current.result.video}`);
      if (!mediaResponse.ok) throw new Error(`Generated video download failed: HTTP ${mediaResponse.status}`);
      const bytes = Buffer.from(await mediaResponse.arrayBuffer());
      if (bytes.length < 1000) throw new Error("The video output is unexpectedly small");
      const output = new URL(`${test.id}.mp4`, folder);
      await writeFile(output, bytes);
      Object.assign(result, { status: "complete", seconds: Number(((Date.now() - started) / 1000).toFixed(1)), bytes: bytes.length, settings: current.result.settings, file: fileURLToPath(output), media: current.result.video });
      console.log(`${test.id}: saved ${bytes.length} bytes in ${result.seconds}s`);
      break;
    }
  } catch (error) {
    Object.assign(result, { status: "error", error: error.message, seconds: Number(((Date.now() - started) / 1000).toFixed(1)) });
    console.error(`${test.id}: ${error.message}`);
  }
  await save();
}
if (cases.length) throw new Error("Model installation did not finish before the acceptance-test deadline.");
if (results.some((result) => result.status !== "complete")) process.exitCode = 1;
else console.log("All requested video generation smoke tests completed.");
