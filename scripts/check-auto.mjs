import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3010";
const prompt = "hey i wanna know what the formula of the area of a circle is, so tell me the formula, and also generate a circle with black outlines and light blue color inside it to represent the area and write the formula of the area on the side, the background has to be white, and finally generate a video of a dot turning into a circle in a smooth way";
const start = Date.now();
const created = await (await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "auto", provider: "ollama", frames: 73, quality: "balanced", messages: [{ role: "user", content: prompt }] }) })).json();
console.log("Circle request", created.id);
if (!created.id) throw new Error(created.error);
let previous;
while (true) {
  const job = await (await fetch(`${base}/api/jobs/${created.id}`)).json();
  if (job.stage !== previous) { previous = job.stage; console.log(job.stage); }
  if (job.status === "error") throw new Error(job.error);
  if (job.status === "complete") {
    const result = { seconds: (Date.now()-start)/1000, prompt, ...job.result };
    await writeFile("outputs/auto-acceptance.json", JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    assert.deepEqual(job.result.outputs.map((output) => output.tool), ["chat", "diagram", "animation"]);
    assert.ok(job.result.outputs.every((output) => output.status === "complete"));
    assert.match(job.result.outputs[0].result.message.content, /(?:π|pi|\\pi)/i);
    break;
  }
  await delay(1000);
}
