import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";

const base = process.env.SIMOAI_TEST_URL || "http://127.0.0.1:3000";
const results = [];
for (const [model, webMode, content] of process.argv.includes("--voice-only") ? [] : [
  ["qwen3:8b", "always", "Read https://example.com/ and explain in one sentence what this page is for. Cite the source."],
  ["auto", "auto", "Search the web for the latest stable Python release. Cite official sources and keep the answer brief."],
  ["auto", "auto", "Hello! What is two plus two? Answer in one short sentence."]
]) {
  const started = Date.now();
  const response = await fetch(base + "/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "ollama", model, webMode, messages: [{ role: "user", content }] }) });
  assert.ok(response.ok, await response.clone().text());
  let job = await response.json();
  while (!["complete", "error", "cancelled"].includes(job.status)) {
    if (Date.now() - started > 240000) { await fetch(base + "/api/jobs/" + job.id, { method: "DELETE" }); throw new Error("Web job timed out"); }
    await delay(1000);
    job = await (await fetch(base + "/api/jobs/" + job.id)).json();
  }
  assert.equal(job.status, "complete", JSON.stringify(job));
  const outputs = job.result.outputs?.map((output) => output.result) || [job.result];
  const sources = outputs.flatMap((output) => output.sources || []);
  if (content.includes("Hello")) assert.equal(sources.length, 0, "Ordinary conversation must not trigger web search");
  else assert.ok(sources.some((source) => source.read), "Expected a source read from a public webpage");
  if (model === "auto" && !content.includes("Hello")) assert.ok(job.result.outputs.some((output) => output.tool === "web"));
  if (content.includes("example.com")) assert.equal(sources[0].url, "https://example.com/");
  const result = { model, webMode, seconds: (Date.now() - started) / 1000, answer: outputs.map((output) => output.message.content), sources, steps: job.steps };
  results.push(result); console.log(JSON.stringify(result));
}
if (results.length) await writeFile("outputs/web-acceptance.json", JSON.stringify(results, null, 2));

if (!process.argv.includes("--skip-voice")) {
  const socket = new WebSocket(base.replace(/^http/, "ws") + "/api/voice/ws");
  const events = []; let bytes = 0;
  socket.on("message", (data, binary) => { if (binary) bytes += data.length; else events.push(JSON.parse(data.toString())); });
  const waitFor = async (predicate, timeout = 180000) => {
    const started = Date.now();
    while (!predicate()) {
      const error = events.find((event) => event.type === "error");
      if (error) throw new Error(error.message);
      if (Date.now() - started > timeout) throw new Error("Voice web check timed out: " + JSON.stringify(events));
      await delay(250);
    }
  };
  try {
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    socket.send(JSON.stringify({ type: "start", language: "english", voice: "af_heart", model: "qwen3:8b", webMode: "always", assistantName: "Nora", personality: "Be concise and accurate.", messages: [] }));
    await waitFor(() => events.some((event) => event.type === "ready"));
    socket.send(JSON.stringify({ type: "text", text: "Read https://example.com/ and tell me briefly what that page is for." }));
    await waitFor(() => events.some((event) => event.type === "reply_done"));
    const done = events.find((event) => event.type === "reply_done");
    assert.ok(events.some((event) => event.type === "state" && event.state === "searching"), JSON.stringify(events));
    assert.equal(done.sources?.[0]?.url, "https://example.com/");
    assert.ok(bytes > 0, "Expected spoken audio for the sourced voice reply");
    console.log(JSON.stringify({ voice: done, audioBytes: bytes }));
  } finally { socket.close(); }
}
console.log("Real web checks passed.");
