import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";

test("Gemma uses its CUDA-compatible endpoint and media preparation unloads both engines", async () => {
  const calls = [];
  function mock(engine) {
    return http.createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ engine, path: req.url, body });
      if (body?.stream === true) {
        res.setHeader("Content-Type","application/x-ndjson");
        if (body.messages[0].content === "truncated") { res.end(JSON.stringify({message:{content:"partial"},done:false})+"\n"); return; }
        const bytes=Buffer.from(JSON.stringify({message:{content:"56 "},done:false})+"\n"+JSON.stringify({message:{content:"✅"},done:false})+"\n"+JSON.stringify({message:{content:""},done:true,done_reason:"length",eval_count:2})+"\n");
        const split=bytes.indexOf(Buffer.from("✅"))+1;res.write(bytes.subarray(0,split));setTimeout(()=>res.end(bytes.subarray(split)),5);return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(req.url === "/api/ps"
        ? { models: [{ name: engine === "gemma" ? "gemma4:12b" : "qwen3:8b" }] }
        : { message: { content: "56" } }));
    });
  }
  const primary = mock("primary"), gemma = mock("gemma");
  primary.listen(0, "127.0.0.1"); gemma.listen(0, "127.0.0.1");
  await Promise.all([once(primary, "listening"), once(gemma, "listening")]);
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${primary.address().port}`;
  process.env.GEMMA_OLLAMA_BASE_URL = `http://127.0.0.1:${gemma.address().port}`;
  try {
    const { ollamaChat, unloadOllama } = await import("../src/ollama.js");
    const messages = [{ role: "user", content: "7 times 8?" }];
    await ollamaChat(messages, "gemma4:12b");
    await ollamaChat(messages, "qwen3:8b");
    assert.deepEqual(calls.map(call => call.engine), ["gemma", "primary"]);
    let progress=0;
    const streamed=await ollamaChat(messages,"qwen3-coder:30b",{onProgress:chars=>progress=chars});
    assert.equal(streamed.message.content,"56 ✅");assert.equal(streamed.doneReason,"length");assert.equal(streamed.outputTokens,2);assert.ok(streamed.warning);assert.ok(progress>0);
    assert.equal(calls.at(-1).body.options.num_ctx,16384);assert.equal(calls.at(-1).body.options.num_predict,8192);
    await assert.rejects(ollamaChat([{role:"user",content:"truncated"}],"qwen3-coder:30b"),/before completion/);
    await unloadOllama();
    const unloads = calls.filter(call => call.path === "/api/generate");
    assert.deepEqual(unloads.map(call => [call.engine, call.body.model, call.body.keep_alive]), [
      ["primary", "qwen3:8b", 0], ["gemma", "gemma4:12b", 0]
    ]);
  } finally {
    primary.closeAllConnections(); gemma.closeAllConnections();
    await Promise.all([new Promise(resolve => primary.close(resolve)), new Promise(resolve => gemma.close(resolve))]);
  }
});
