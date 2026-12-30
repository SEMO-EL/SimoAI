import { memoryContext, rememberTurn } from "./memory.js";
import { spawn } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { createWriteStream, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { ollamaEndpoint } from "./ollama.js";
import { research, needsWeb, webMode } from "./web.js";
import { parseDesktopAction, runDesktopAction } from "./desktop-actions.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const workerURL = process.env.SIMOAI_VOICE_URL || "http://127.0.0.1:11437";
const voiceModel = process.env.SIMOAI_VOICE_MODEL || "qwen3:8b";
const catalog = JSON.parse(readFileSync(new URL("../public/voice-catalog.json", import.meta.url), "utf8"));
let worker;
let startup;
let activeSocket;
let releasing;

export const voiceActive = () => Boolean(activeSocket);

export async function voiceStatus() {
  try {
    const response = await fetch(workerURL + "/status", { signal: AbortSignal.timeout(1500) });
    const status = await response.json();
    if (status.service !== "SimoAI Voice") throw new Error("Unexpected voice service.");
    return { ...status, connected: true, model: voiceModel, active: voiceActive() };
  } catch {
    return { connected: false, ready: false, model: voiceModel, stage: worker ? "Starting voice service" : "Voice is off", error: "" };
  }
}

export async function startVoiceWorker() {
  if ((await voiceStatus()).connected || worker) return;
  if (startup) return startup;
  startup = (async () => {
    const python = process.env.SIMOAI_VOICE_PYTHON || root + (process.platform === "win32" ? "runtime/voice/Scripts/python.exe" : "runtime/voice/bin/python");
    await access(python).catch(() => { throw new Error("Voice needs installation. Run scripts/install-voice.ps1."); });
    await mkdir(root + "outputs", { recursive: true });
    const log = createWriteStream(root + "outputs/voice-runtime.log", { flags: "a" });
    const child = spawn(python, ["-u", root + "scripts/voice-worker.py"], {
      cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, HF_HOME: root + "runtime/voice-models", HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_DISABLE_IMPLICIT_TOKEN: "1", HF_HUB_OFFLINE: "1" }
    });
    worker = child;
    process.once("exit", () => child.kill());
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.once("error", () => { if (worker === child) worker = undefined; log.end(); });
    child.once("exit", () => { if (worker === child) worker = undefined; log.end(); });
  })().finally(() => { startup = undefined; });
  return startup;
}

export async function releaseVoiceGPU() {
  if (activeSocket) return;
  if (releasing) return releasing;
  releasing = (async () => {
    if (!(await voiceStatus()).sttLoaded) return;
    await fetch(workerURL + "/release", { method: "POST", signal: AbortSignal.timeout(10000) });
  })().catch(() => {}).finally(() => { releasing = undefined; });
  return releasing;
}

export async function stopVoiceWorker() {
  activeSocket?.close(1001, "SimoAI is closing");
  const child = worker;
  worker = undefined;
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    await new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("exit", resolve); killer.once("error", resolve);
    });
  } else child.kill();
}

export function attachVoice(server, { busy, prepare, companion, desktopAction = runDesktopAction }) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 24000 * 4 * 5 });
  server.on("upgrade", (request, socket, head) => {
    const path = new URL(request.url, "http://localhost").pathname;
    const origins = ["http://localhost:" + server.address().port, "http://127.0.0.1:" + server.address().port];
    const desktop = path === "/api/companion/voice" && companion?.authorize(request);
    if (!desktop && (path !== "/api/voice/ws" || (request.headers.origin && !origins.includes(request.headers.origin)))) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => connect(client, desktop ? companion.session() : undefined));
  });
  server.once("close", () => { for (const socket of sockets.clients) socket.terminate(); sockets.close(); });

  function connect(client, desktop) {
    const send = (data) => {
      desktop?.record(data, model);
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(data));
    };
    if (activeSocket || busy()) {
      client.send(JSON.stringify({ type: "error", message: "Finish the current request or voice conversation first." }));
      client.close(1008);
      return;
    }
    activeSocket = client;
    let upstream;
    let started = false;
    let startupTimeout;
    let speechEpoch = 0;
    let turn = 0;
    let controller;
    let messages = [];
    let language = "english";
    let voice = "af_heart";
    let model = voiceModel;
    let mode = "off";
    let responding = false;
    let responseText = "";
    let responseSources = [];
    let firstAudio = 0;
    let turnStarted = 0;
    const sessionAbort = new AbortController();
    const heartbeat = setInterval(() => client.ping(), 15000);
    let alive = true;
    client.on("pong", () => { alive = true; });
    const timeout = setInterval(() => { if (!alive) client.terminate(); alive = false; }, 30000);

    function interrupt() {
      const interruptedTurn = turn;
      turn++;
      controller?.abort();
      if (responding && responseText.trim()) {
        messages.push({ role: "assistant", content: responseText });
        send({ type: "reply_done", turn: interruptedTurn, text: responseText, sources: responseSources, interrupted: true });
      }
      responding = false;
      send({ type: "interrupted", turn });
    }

    async function say(text, current, signal) {
      const clean = text.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1").replace(/\[\d+\]|https?:\/\/\S+/g, "").replace(/[*_#\x60]/g, "").trim();
      if (!clean || signal.aborted) return;
      const response = await fetch(workerURL + "/tts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: clean, language, voice }), signal
      });
      if (!response.ok) throw new Error("Speech synthesis failed. Check the voice service.");
      for await (const chunk of response.body) {
        if (signal.aborted || current !== turn || client.readyState !== WebSocket.OPEN) break;
        if (!firstAudio) {
          firstAudio = Date.now();
          send({ type: "audio_start", turn: current, sampleRate: 24000, latencyMs: firstAudio - turnStarted });
        }
        while (client.bufferedAmount > 512000) { await delay(20, undefined, { signal }); }
        client.send(chunk, { binary: true });
      }
    }

    async function answer(text, { spoken = false } = {}) {
      interrupt();
      const current = turn;
      controller = new AbortController();
      const responseController = controller;
      const signal = AbortSignal.any([responseController.signal, sessionAbort.signal, AbortSignal.timeout(90000)]);
      messages.push({ role: "user", content: text });
      send({ type: "user", text, turn: current });
      send({ type: "state", state: "thinking" });
      responding = true;
      responseText = "";
      responseSources = [];
      firstAudio = 0;
      turnStarted = Date.now();
      let unsaid = "";
      let synthesis = Promise.resolve();
      let synthesisError;
      const queueSpeech = (sentence) => {
        synthesis = synthesis.then(() => say(sentence, current, signal)).catch((error) => {
          synthesisError ||= error;
          if (!signal.aborted) responseController.abort(error);
        });
      };
      try {
        const action = spoken ? parseDesktopAction(text) : undefined;
        if (action) {
          const confirmation = await desktopAction(action, { signal, language });
          if (current !== turn || signal.aborted) return;
          responseText = confirmation;
          send({ type: "reply", turn: current, text: responseText });
          queueSpeech(responseText);
        } else {
          let evidence;
          if (needsWeb(text, mode)) {
            send({ type: "state", state: "searching" });
            evidence = await research(text, { signal, report: (message) => { if (current === turn) send({ type: "state", state: "searching", message }); } });
            if (current !== turn || signal.aborted) return;
            responseSources = evidence.sources;
            send({ type: "state", state: "thinking" });
          }
          const memories = await memoryContext(text, { signal, timeoutMs: 1500 });
          const response = await fetch(ollamaEndpoint(model) + "/api/chat", {
            method: "POST", headers: { "Content-Type": "application/json" }, signal,
            body: JSON.stringify({ model, messages: [messages[0], ...messages.slice(1).slice(-16), ...(memories ? [{ role: "system", content: memories }] : []), ...(evidence ? [{ role: "system", content: evidence.context + " This is a spoken answer. Omit citation numbers and URLs from speech; sources will be displayed separately in chat." }] : [])],
              stream: true, think: false, keep_alive: "10m",
              options: { num_ctx: 4096, num_predict: 384, temperature: 0.6 } })
          });
          if (!response.ok) throw new Error((await response.json()).error || "The voice chat model could not respond.");
          let pending = "";
          const decoder = new TextDecoder();
          const consume = (line) => {
            if (current !== turn || signal.aborted) return;
            if (!line.trim()) return;
            const data = JSON.parse(line);
            if (data.error) throw new Error(data.error);
            const text = data.message?.content || "";
            responseText += text;
            unsaid += text;
            if (text) send({ type: "reply", turn: current, text: responseText });
            const boundary = unsaid.match(/^([\s\S]*?[.!?;:](?:\s|$)|[\s\S]{70,}?,\s)/);
            if (boundary) { queueSpeech(boundary[0]); unsaid = unsaid.slice(boundary[0].length); }
          };
          for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true });
            const lines = pending.split("\n");
            pending = lines.pop();
            for (const line of lines) consume(line);
          }
          pending += decoder.decode();
          if (pending.trim()) consume(pending);
          if (unsaid.trim()) queueSpeech(unsaid);
        }
        await synthesis;
        if (synthesisError) throw synthesisError;
        if (current !== turn || signal.aborted) return;
        if (!responseText.trim()) throw new Error("The voice model returned an empty answer.");
        messages.push({ role: "assistant", content: responseText });
        rememberTurn({ provider: "ollama", conversationId: "voice", messages: [{ role: "user", content: text }] });
        responding = false;
        send({ type: "reply_done", turn: current, text: responseText, sources: responseSources, latencyMs: firstAudio ? firstAudio - turnStarted : undefined });
      } catch (error) {
        await synthesis;
        if (current === turn && !sessionAbort.signal.aborted) {
          responding = false;
          send({ type: "reply_done", turn: current, text: responseText, sources: responseSources, interrupted: true });
          send({ type: "error", message: error.message || "Voice response failed." });
        }
      }
    }

    client.on("message", async (data, binary) => {
      try {
        if (binary) {
          if (upstream?.readyState === WebSocket.OPEN && upstream.bufferedAmount < 512000) upstream.send(data);
          return;
        }
        let command = JSON.parse(data.toString());
        if (command.type === "start" && !started) {
          started = true;
          startupTimeout = setTimeout(() => {
            send({ type: "error", message: "Voice startup timed out. Try again; check that Ollama and the voice service are responding." });
            sessionAbort.abort();
            client.close(1011, "Voice startup timed out");
          }, 60000);
          if (desktop) command = await desktop.start();
          language = command.language === "french" ? "french" : "english";
          voice = command.voice || (language === "french" ? "ff_siwis" : "af_heart");
          model = command.model || voiceModel;
          mode = webMode(command.webMode);
          if (!catalog.voices.some((entry) => entry.id === voice && entry.language === language)) throw new Error("Choose a Kokoro voice for the selected language.");
          if (!catalog.models.some((entry) => entry.id === model)) throw new Error("Choose one of the available conversation models.");
          messages = [{ role: "system", content:
            "You are " + String(command.assistantName || "SimoAI").slice(0, 60) + ". " +
            String(command.personality || "Helpful and clear.").slice(0, 1000) +
            " You are in a live spoken conversation. Answer in " + (language === "french" ? "French" : "English") +
            ". Keep most replies to one to three short sentences. Begin directly with the answer and skip introductory praise or filler. Speak naturally. Avoid markdown, lists, tables, code blocks and thinking aloud. A separate voice shortcut handler opens supported apps and websites. Never claim you opened something yourself. Media generation and file operations are available in the main text chat." },
          ...(Array.isArray(command.messages) ? command.messages.filter((m) => ["user", "assistant"].includes(m.role) && typeof m.content === "string" && !m.error).slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })) : [])];
          send({ type: "state", state: "loading", message: "Preparing local voice models" });
          await Promise.all([prepare(sessionAbort.signal), startVoiceWorker()]);
          for (let i = 0; i < 180; i++) {
            sessionAbort.signal.throwIfAborted();
            const status = await voiceStatus();
            if (status.error) throw new Error(status.error);
            if (status.ready) break;
            send({ type: "state", state: "loading", message: status.stage || "Starting voice service" });
            if (i === 179) throw new Error("Voice is taking too long to start. Check outputs/voice-runtime.log.");
            await delay(1000, undefined, { signal: sessionAbort.signal });
          }
          sessionAbort.signal.throwIfAborted();
          send({ type: "state", state: "loading", message: "Loading voice chat and speech recognition" });
          upstream = new WebSocket(workerURL.replace(/^http/, "ws") + "/stt?language=" + (language === "french" ? "fr" : "en"));
          let recognizeReady;
          const recognition = new Promise((resolve, reject) => {
            recognizeReady = resolve;
            upstream.once("error", reject);
            upstream.once("close", () => reject(new Error("Speech recognition disconnected.")));
          });
          upstream.on("message", (data) => {
            const event = JSON.parse(data.toString());
            if (event.utterance !== undefined && event.utterance !== speechEpoch) return;
            if (event.type === "ready") recognizeReady(event);
            else if (event.type === "transcript" && event.final) void answer(event.text, { spoken: true });
            else send(event);
          });
          upstream.on("error", () => { send({ type: "error", message: "Speech recognition disconnected." }); client.close(); });
          upstream.on("close", () => { if (client.readyState === WebSocket.OPEN) client.close(1011, "Speech recognition ended"); });
          const [ready] = await Promise.all([recognition, (async () => {
            const warm = await fetch(ollamaEndpoint(model) + "/api/generate", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model, keep_alive: "10m", options: { num_ctx: 4096 } }),
              signal: sessionAbort.signal
            });
            if (!warm.ok) {
              const failure = await warm.json().catch(() => ({}));
              throw new Error(failure.error || "The voice chat model could not load. Check Ollama.");
            }
            await warm.arrayBuffer();
          })()]);
          sessionAbort.signal.throwIfAborted();
          clearTimeout(startupTimeout);
          send({ ...ready, model, engine: catalog.engine });
        } else if (["speech_start", "speech_end", "commit"].includes(command.type)) {
          if (command.type === "speech_start") { speechEpoch++; interrupt(); }
          if (upstream?.readyState === WebSocket.OPEN) upstream.send(JSON.stringify({ type: command.type, utterance: speechEpoch }));
        } else if (command.type === "interrupt") {
          speechEpoch++;
          interrupt();
          if (upstream?.readyState === WebSocket.OPEN) upstream.send(JSON.stringify({ type: "interrupt", utterance: speechEpoch }));
        }
        else if (command.type === "text" && started && upstream?.readyState === WebSocket.OPEN && typeof command.text === "string" && command.text.trim()) {
          void answer(command.text.trim().slice(0, 2000));
        }
      } catch (error) {
        clearTimeout(startupTimeout);
        send({ type: "error", message: error.message });
        client.close(1011);
      }
    });
    client.once("close", async () => {
      clearTimeout(startupTimeout);
      clearInterval(heartbeat); clearInterval(timeout);
      sessionAbort.abort(); controller?.abort(); upstream?.close();
      if (responding && responseText.trim()) desktop?.record({ type: "reply_done", text: responseText, sources: responseSources, interrupted: true }, model);
      desktop?.close();
      await delay(150);
      if (activeSocket === client) activeSocket = undefined;
      await releaseVoiceGPU();
      if (!activeSocket) await fetch(ollamaEndpoint(model) + "/api/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(10000)
      }).catch(() => {});
    });
  }
}
