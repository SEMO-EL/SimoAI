import { setTimeout as delay } from "node:timers/promises";
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3010";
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
const coding = await run("Auto coding", { model: "auto", messages: [{ role: "user", content: "Write a JavaScript function isEven(n) and show three test cases. Be concise." }] });
if (!coding.outputs?.some((output) => output.status === "complete" && output.result.model === "qwen3-coder:30b")) throw new Error("Coding was not sent to Qwen3-Coder.");
if (process.argv.includes("--coding-only")) process.exit(0);
await run("FLUX to Wan", { model: "auto", imageWidth: 832, imageHeight: 480, quality: "fast", frames: 49, aspect: "source", seed: 31415, enhance: true,
  messages: [{ role: "user", content: "Create an image of a small glass greenhouse beside a mountain lake at sunrise, then animate that image into a video with gently moving mist and a slow camera push-in." }] });
