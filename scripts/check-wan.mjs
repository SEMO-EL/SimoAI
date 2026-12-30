import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3000";
const reference = process.argv[2];
if (!reference) throw Error("Supply the path to the 559x528 reference PNG used for this regression.");
const image = `data:image/png;base64,${(await readFile(reference)).toString("base64")}`;
const prompt = "Animate this manga panel with restrained motion. Preserve the original drawing, character identity, outlines and composition. Subtle drifting smoke and a very slow camera push-in. The character holds the original pose. One continuous shot, no cuts, no new objects, no live-action transformation.";
const start = Date.now();
const response = await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "ollama", model: "wan2.2-ti2v-5b", quality: "quality", frames: 49, aspect: "source", sourceWidth: 559, sourceHeight: 528, enhance: false, seed: 31415, messages: [{ role: "user", content: prompt, attachments: [{ name: "reference.png", type: "image/png", preview: image, width: 559, height: 528 }] }] }) });
const created = await response.json();
assert.ok(response.ok, created.error);
console.log("Wan regression:", created.id);
let previous;
while (Date.now() - start < 20 * 60 * 1000) {
  const job = await (await fetch(`${base}/api/jobs/${created.id}`)).json();
  if (job.stage !== previous) { previous = job.stage; console.log(job.stage); }
  if (["error", "cancelled"].includes(job.status)) throw Error(job.error || job.status);
  if (job.status === "complete") {
    const result = { seconds: (Date.now() - start) / 1000, ...job.result };
    await writeFile("outputs/wan-acceptance.json", JSON.stringify(result, null, 2));
    await writeFile("outputs/wan-acceptance.mp4", Buffer.from(await (await fetch(new URL(result.video, base))).arrayBuffer()));
    assert.equal(result.mode, "image-to-video");
    assert.ok(result.settings.width * result.settings.height * result.settings.frames <= 25_600_000);
    console.log(JSON.stringify(result));
    process.exit(0);
  }
  await delay(2000);
}
await fetch(`${base}/api/jobs/${created.id}`, { method: "DELETE" });
throw Error("Regression render exceeded 20 minutes and was cancelled.");
