import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const base = process.env.SIMOAI_TEST_URL || "http://127.0.0.1:3000";
const browser = await chromium.launch({ headless: !process.argv.includes("--headed"), executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage(); const errors = [];
  await page.route("**/api/companion/open", (route) => route.fulfill({ status: 501, json: { error: "Exercising the browser voice window" } }));
  await page.route("**/api/companion/profile", (route) => route.fulfill({ json: { ready: false } }));
  await page.route("**/api/companion/inbox?*", (route) => route.fulfill({ json: { active: false, messages: [] } }));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext({ sampleRate: 24000 }); await context.resume();
      const destination = context.createMediaStreamDestination();
      window.companionTestInput = { context, destination }; return destination.stream;
    };
  });
  await page.goto(base);
  await page.locator("#model").selectOption("qwen3:8b");
  await page.locator("#webMode").selectOption("off");
  await page.locator("#messageInput").fill("Explain how rainbows form in two sentences.");
  await page.locator("#chatForm").evaluate((form) => form.requestSubmit());
  await page.locator(".message.assistant").waitFor({ timeout: 120000 });
  assert.equal(await page.locator(".error-message").count(), 0);
  await page.waitForFunction(() => document.getElementById("titlePending").hidden);
  const title = await page.locator("#conversationTitle").textContent();
  assert.notEqual(title, "Explain how rainbows form in two sentence");
  const titleData = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("simoai", 1); request.onerror = reject;
    request.onsuccess = () => { const database = request.result; const read = database.transaction("settings").objectStore("settings").get("state"); read.onsuccess = () => { resolve(read.result.chats.find((chat) => chat.id === read.result.activeChatId)); database.close(); }; };
  }));
  assert.equal(titleData.titleModel, "qwen3:0.6b"); assert.equal(titleData.titleStatus, "auto");
  console.log(JSON.stringify({ title, titleModel: titleData.titleModel }));
  await page.locator("#openCompanion").click();
  await page.waitForFunction(() => Boolean(window.documentPictureInPicture?.window));
  const companion = context.pages().find((entry) => entry !== page);
  await companion.setViewportSize({ width: 340, height: 550 });
  companion.on("pageerror", (error) => errors.push(error.message));
  await companion.locator("#companionCharacter").selectOption("nora");
  await companion.locator("#voiceStart").click();
  await companion.waitForFunction(() => document.getElementById("voiceVisual").dataset.state === "listening" || !document.getElementById("voiceError").hidden, { timeout: 180000 });
  assert.equal(await companion.locator("#voiceError").isVisible(), false, await companion.locator("#voiceError").textContent());
  const fixture = await fetch("http://127.0.0.1:11437/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "What is two plus two?", language: "english", voice: "af_heart" }) });
  assert.ok(fixture.ok, "Voice fixture generation failed");
  const pcm = Buffer.from(await fixture.arrayBuffer()).toString("base64");
  const other = await context.newPage(); await other.goto("about:blank"); await other.bringToFront();
  for (const target of [page, other]) {
    const session = await context.newCDPSession(target); await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
  await other.bringToFront();
  await other.waitForFunction(() => document.hasFocus());
  console.log("Background state", JSON.stringify({ mainFocused: await page.evaluate(() => document.hasFocus()), otherFocused: await other.evaluate(() => document.hasFocus()) }));
  assert.equal(await page.evaluate(() => document.hasFocus()), false, "The main SimoAI page should not have focus");
  await page.evaluate((pcm) => {
    const { context, destination } = window.companionTestInput;
    const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
    const samples = new Float32Array(bytes.buffer), buffer = context.createBuffer(1, samples.length, 24000); buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource(); source.buffer = buffer; source.connect(destination); source.start();
  }, pcm);
  await companion.waitForFunction(() => /First audio/.test(document.getElementById("voiceFootnote").textContent) || !document.getElementById("voiceError").hidden, { timeout: 90000 });
  assert.equal(await companion.locator("#voiceError").isVisible(), false, await companion.locator("#voiceError").textContent());
  await page.locator(".message.assistant").waitFor({ timeout: 90000 });
  const result = { title, recognized: await companion.locator("#voiceUserCaption").textContent(), reply: await companion.locator("#voiceAnswerCaption").textContent(), latency: await companion.locator("#voiceFootnote").textContent(), mainPageFocused: await page.evaluate(() => document.hasFocus()), mainPageHidden: await page.evaluate(() => document.hidden) };
  assert.match(result.reply, /four|4/i);
  console.log(JSON.stringify(result));
  await companion.screenshot({ path: "outputs/companion-live.png" });
  if (process.argv.includes("--headed")) { console.log("Keeping the companion open briefly for native window inspection."); await delay(15000); }
  await companion.locator("#voiceMute").click(); assert.equal(await companion.locator("#voiceMute").getAttribute("aria-pressed"), "true");
  await companion.locator("#voicePopout").click();
  await page.locator("#voiceDialog[open]").waitFor();
  assert.equal(await page.locator("#voiceStart").getAttribute("data-active"), "true");
  await page.locator("#voiceClose").click();
  assert.equal(await page.evaluate(() => window.companionTestInput.destination.stream.getTracks().every((track) => track.readyState === "ended")), true);
  await page.waitForFunction(() => document.getElementById("titlePending").hidden, { timeout: 45000 });
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await (await fetch(base + "/api/voice/status")).json();
    const models = (await (await fetch("http://127.0.0.1:11435/api/ps")).json()).models || [];
    if (!status.active && !status.sttLoaded && !models.length) break;
    assert.notEqual(attempt, 59, "Voice models were not released after closing the companion"); await delay(500);
  }
  await page.reload(); await page.locator(".message.assistant").waitFor();
  assert.match(await page.locator(".message.assistant .message-content").textContent(), /four|4/i);
  assert.deepEqual(errors, []);
  await writeFile("outputs/companion-acceptance.json", JSON.stringify(result, null, 2));
  console.log("Real companion checks passed: AI title, speech recognition and playback with another tab focused, active-call docking, persisted history and microphone/GPU cleanup.");
} finally { await browser.close(); }
