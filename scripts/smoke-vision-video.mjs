import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3010";
const imageResponse = await fetch(`${base}/api/generated-image?filename=FLUX_00001_.png&subfolder=SimoAI&type=output`);
assert.equal(imageResponse.ok, true);
const image = `data:image/png;base64,${Buffer.from(await imageResponse.arrayBuffer()).toString("base64")}`;
const attachments = [{ name: "greenhouse.png", type: "image/png", preview: image, width: 832, height: 480 }];
async function run(name, body) {
  const response = await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "ollama", ...body }) });
  const created = await response.json();
  if (!response.ok) throw new Error(created.error);
  console.log(`${name}: ${created.id}`);
  let previous;
  while (true) {
    const job = await (await fetch(`${base}/api/jobs/${created.id}`)).json();
    if (previous !== job.stage) { console.log(`${name}: ${job.stage}`); previous = job.stage; }
    if (["error", "cancelled"].includes(job.status)) throw new Error(job.error);
    if (job.status === "complete") { console.log(JSON.stringify({ test: name, ...job.result })); return job.result; }
    await delay(1500);
  }
}
const vision = await run("Auto vision", { model: "auto", messages: [{ role: "user", content: "Describe what is in this image in one sentence.", attachments }] });
assert.equal(vision.model, "gemma3:12b");
const video = await run("Balanced reference video", { model: "wan2.2-ti2v-5b", sourceWidth: 832, sourceHeight: 480, quality: "balanced", frames: 49, aspect: "source", seed: 27182, enhance: true,
  messages: [{ role: "user", content: "Animate this scene: mist drifts gently over the lake, soft ripples move across the water, slow camera push-in toward the greenhouse. Preserve the building and mountains.", attachments }] });
assert.equal(video.mode, "image-to-video");
assert.equal(video.settings.width, 832);
assert.equal(video.settings.steps, 24);
assert.equal(Boolean(video.warning), false);
