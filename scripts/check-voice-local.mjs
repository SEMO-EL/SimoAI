import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const base = process.env.SIMOAI_TEST_URL || "http://127.0.0.1:3000";
const worker = process.env.SIMOAI_VOICE_URL || "http://127.0.0.1:11437";
const french = process.argv.includes("--french");
for (let attempt = 0; attempt < 90; attempt++) {
  const status = await (await fetch(base + "/api/voice/status")).json();
  if (status.error) throw new Error(status.error);
  if (status.ready) break;
  if (attempt === 89) throw new Error("Voice service did not start.");
  await delay(1000);
}
const fixture = await fetch(worker + "/tts", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text: french ? "Bonjour, comment t'appelles-tu et quelle langue parles-tu ?" : "What is two plus two?", language: french ? "french" : "english", voice: french ? "ff_siwis" : "af_heart" })
});
assert.ok(fixture.ok, "Kokoro fixture generation failed");
const pcm = Buffer.from(await fixture.arrayBuffer()).toString("base64");
const browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route("**/api/companion/inbox?*", (route) => route.fulfill({ json: { active: false, messages: [] } }));
  await page.route("**/api/companion/profile", (route) => route.fulfill({ json: { ready: false } }));
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Feed recorded local speech through the same MediaStream and worklet as a microphone.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext({ sampleRate: 24000 });
      await context.resume();
      const destination = context.createMediaStreamDestination();
      window.voiceTestInput = { context, destination };
      return destination.stream;
    };
  });
  await page.goto(base);
  await page.locator("#openVoice").click();
  await page.locator('[data-profile="' + (french ? "elise" : "nora") + '"]').click();
  await page.locator("#voiceStart").click();
  await page.waitForFunction(() => document.querySelector("#voiceVisual").dataset.state === "listening" || !document.getElementById("voiceError").hidden, { timeout: 120000 });
  assert.equal(await page.locator("#voiceError").isVisible(), false, await page.locator("#voiceError").textContent());
  await page.evaluate((pcm) => {
    const { context, destination } = window.voiceTestInput;
    const bytes = Uint8Array.from(atob(pcm), (char) => char.charCodeAt(0));
    const samples = new Float32Array(bytes.buffer);
    const buffer = context.createBuffer(1, samples.length, 24000);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(destination); source.start();
  }, pcm);
  await page.waitForFunction(() => /First audio/.test(document.getElementById("voiceFootnote").textContent) || !document.getElementById("voiceError").hidden, { timeout: 90000 });
  assert.equal(await page.locator("#voiceError").isVisible(), false, await page.locator("#voiceError").textContent());
  await page.locator(".message.assistant").waitFor({ timeout: 60000 });
  console.log(JSON.stringify({
    recognized: await page.locator("#voiceUserCaption").textContent(),
    reply: await page.locator("#voiceAnswerCaption").textContent(),
    latency: await page.locator("#voiceFootnote").textContent()
  }));
  assert.match(await page.locator("#voiceAnswerCaption").textContent(), french ? /élise|elise/i : /four|4/i);
  await mkdir("outputs", { recursive: true });
  await page.screenshot({ path: french ? "outputs/voice-live-fr.png" : "outputs/voice-live.png" });
  await page.locator("#voiceMute").click();
  assert.equal(await page.locator("#voiceMute").getAttribute("aria-pressed"), "true");
  await page.locator("#voiceInterrupt").click();
  await delay(300);
  await page.locator("#voiceClose").click();
  assert.equal(await page.evaluate(() => window.voiceTestInput.destination.stream.getTracks().every((track) => track.readyState === "ended")), true);
  await page.reload();
  await page.locator(".message.user").waitFor();
  await page.locator(".message.assistant").waitFor();
  assert.match(await page.locator(".message.user .message-content").first().textContent(), french ? /bonjour|appelle|langue/i : /two|2/i);
  for (let attempt = 0; attempt < 30; attempt++) {
    const status = await (await fetch(base + "/api/voice/status")).json();
    if (!status.active && !status.sttLoaded) break;
    if (attempt === 29) throw new Error("Speech recognition was not released.");
    await delay(500);
  }
  assert.deepEqual(errors, []);
  console.log("Live voice checks passed: recognition, spoken reply, mute, interruption, persistence and microphone cleanup.");
} finally { await browser.close(); }
