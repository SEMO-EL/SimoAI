import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";

test("voice streams recognized speech, text and audio, handles interruption and releases models", async () => {
  const requests = [];
  const launches = [];
  let transcript = "What is two plus two?";
  let sttLoaded = false;
  let speechConnected;
  const recognitionStarted = new Promise((resolve) => { speechConnected = resolve; });
  let warmed = false;
  let failWarm = false;
  const external = http.createServer(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ path: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/status") return res.end(JSON.stringify({ service: "SimoAI Voice", ready: true, sttLoaded }));
    if (req.url === "/release") { sttLoaded = false; return res.end("{}"); }
    if (req.url === "/api/generate") {
      if (failWarm && body.keep_alive !== 0) {
        res.statusCode = 500;
        return res.end(JSON.stringify({ error: "Not enough memory to load voice model" }));
      }
      if (body.keep_alive !== 0) {
        // Startup must connect recognition while Ollama is still loading.
        await recognitionStarted;
        await delay(30);
        warmed = true;
      }
      return res.end("{}");
    }
    if (req.url === "/api/chat") {
      res.setHeader("Content-Type", "application/x-ndjson");
      res.write(JSON.stringify({ message: { content: "The answer is four. " } }) + "\n");
      await delay(30);
      return res.end(JSON.stringify({ done: true }));
    }
    if (req.url === "/tts") {
      res.setHeader("Content-Type", "application/octet-stream");
      res.write(Buffer.from(new Float32Array([.1, .2, .1]).buffer));
      await delay(40);
      return res.end(Buffer.from(new Float32Array([.2, .1, 0]).buffer));
    }
    res.statusCode = 404; res.end("{}");
  });
  const mockSpeech = new WebSocketServer({ server: external });
  mockSpeech.on("connection", (socket) => {
    sttLoaded = true;
    speechConnected();
    socket.send(JSON.stringify({ type: "ready", sampleRate: 24000 }));
    socket.on("message", (data, binary) => {
      if (!binary && JSON.parse(data.toString()).type === "commit") socket.send(JSON.stringify({ type: "transcript", text: transcript, final: true }));
    });
  });
  external.listen(0, "127.0.0.1"); await once(external, "listening");
  process.env.SIMOAI_VOICE_URL = process.env.OLLAMA_BASE_URL = "http://127.0.0.1:" + external.address().port;
  const { attachVoice, voiceActive } = await import("../src/voice.js");
  const server = http.createServer();
  attachVoice(server, {
    busy: () => false, prepare: async () => {},
    desktopAction: async (action) => { launches.push(action); return "Opening ChatGPT."; }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const client = new WebSocket("ws://127.0.0.1:" + server.address().port + "/api/voice/ws");
  const events = [];
  let bytes = 0;
  client.on("message", (data, binary) => { if (binary) bytes += data.length; else events.push(JSON.parse(data.toString())); });
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(10); }
    throw new Error("Voice test timed out: " + JSON.stringify(events));
  };
  try {
    await once(client, "open");
    client.send(JSON.stringify({ type: "start", language: "english", voice: "bm_george", model: "qwen3:14b", assistantName: "Theo", personality: "Be thoughtful and witty.", messages: [] }));
    await waitFor(() => events.some((event) => event.type === "ready"));
    assert.equal(warmed, true, "Listening starts only after both models are ready");
    assert.equal(voiceActive(), true);
    client.send(Buffer.from(new Float32Array(1920).buffer));
    client.send(JSON.stringify({ type: "commit" }));
    await waitFor(() => events.some((event) => event.type === "reply_done"));
    assert.equal(events.find((event) => event.type === "user").text, "What is two plus two?");
    assert.ok(events.some((event) => event.type === "reply"));
    assert.ok(events.some((event) => event.type === "audio_start"));
    assert.equal(bytes, 24);
    const chat = requests.find((request) => request.path === "/api/chat").body;
    assert.equal(chat.think, false);
    assert.equal(chat.stream, true);
    assert.equal(chat.keep_alive, "10m");
    assert.equal(chat.model, "qwen3:14b");
    assert.match(chat.messages[0].content, /Theo.*thoughtful and witty/);
    assert.equal(requests.find((request) => request.path === "/tts").body.voice, "bm_george");
    client.send(JSON.stringify({ type: "text", text: "Say more" }));
    await waitFor(() => events.filter((event) => event.type === "reply").length > 1);
    client.send(JSON.stringify({ type: "interrupt" }));
    await waitFor(() => events.some((event) => event.type === "reply_done" && event.interrupted));
    const previousCalls = requests.filter((request) => request.path === "/api/chat").length;
    for (const upstream of mockSpeech.clients) upstream.send(JSON.stringify({ type: "transcript", text: "Open Claude.", final: true, utterance: -1 }));
    await delay(50);
    assert.equal(launches.length, 0, "A stale transcript must never launch an app");
    transcript = "Open ChatGPT.";
    client.send(JSON.stringify({ type: "commit" }));
    await waitFor(() => events.some((event) => event.type === "reply_done" && event.text === "Opening ChatGPT."));
    assert.deepEqual(launches, [{ kind: "app", id: "chatgpt" }]);
    assert.equal(requests.filter((request) => request.path === "/api/chat").length, previousCalls);
    assert.ok(requests.some((request) => request.path === "/tts" && request.body.text === "Opening ChatGPT."));
    const replyCount = events.filter((event) => event.type === "reply_done").length;
    client.send(JSON.stringify({ type: "text", text: "Open Claude." }));
    await waitFor(() => events.filter((event) => event.type === "reply_done").length > replyCount);
    assert.equal(launches.length, 1);
    client.close(); await once(client, "close");
    await waitFor(() => requests.some((request) => request.path === "/release"));
    assert.equal(sttLoaded, false);
    assert.equal(voiceActive(), false);
    failWarm = true;
    const retry = new WebSocket("ws://127.0.0.1:" + server.address().port + "/api/voice/ws");
    const failures = [];
    retry.on("message", (data, binary) => { if (!binary) failures.push(JSON.parse(data)); });
    await once(retry, "open");
    const closed = once(retry, "close");
    retry.send(JSON.stringify({ type: "start" }));
    await closed;
    await waitFor(() => !voiceActive() && !sttLoaded);
    assert.ok(failures.some((event) => event.type === "error" && /Not enough memory/.test(event.message)));
    assert.equal(failures.some((event) => event.type === "ready"), false);
  } finally {
    client.terminate();
    for (const client of mockSpeech.clients) client.terminate();
    await delay(200);
    server.closeAllConnections(); external.closeAllConnections();
    await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => external.close(resolve))]);
    mockSpeech.close();
  }
});
