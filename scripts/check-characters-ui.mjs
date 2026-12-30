import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route("**/api/companion/profile", (route) => route.fulfill({ json: { ready: false } }));
  await page.route("**/api/companion/inbox?*", (route) => route.fulfill({ json: { active: false, messages: [] } }));
  await page.route("**/api/titles", (route) => route.fulfill({ status: 503, json: { error: "Title model omitted from this isolated UI check" } }));
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.characterRequests = [];
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
    window.WebSocket = class {
      static OPEN = 1;
      constructor() { this.readyState = 1; this.bufferedAmount = 0; setTimeout(() => this.onopen?.(), 0); }
      send(raw) {
        if (typeof raw !== "string") return;
        const message = JSON.parse(raw);
        if (message.type !== "start") return;
        window.characterRequests.push(message);
        const emit = (event) => this.onmessage?.({ data: JSON.stringify(event) });
        setTimeout(() => {
          emit({ type: "ready", model: message.model });
          emit({ type: "user", text: "A question for " + message.assistantName, turn: 1 });
          emit({ type: "reply", text: "I am " + message.assistantName, turn: 1 });
          emit({ type: "reply_done", text: "I am " + message.assistantName, turn: 1 });
        }, 50);
      }
      close() { this.readyState = 3; this.onclose?.(); }
    };
  });
  await page.goto("http://127.0.0.1:3000");
  await page.locator("#openVoice").click();
  assert.equal(await page.locator(".character-card").count(), 6);
  assert.equal(await page.locator("#voiceSpeaker option").count(), 28);
  const talk = async (id, count) => {
    await page.locator('[data-profile="' + id + '"]').click();
    await page.locator("#voiceStart").click();
    await page.waitForFunction((count) => window.characterRequests.length === count && document.querySelector("#voiceAnswerCaption").textContent.startsWith("I am "), count, { timeout: 6000 }).catch(async (error) => {
      console.log(JSON.stringify(await page.evaluate(() => ({ requests: window.characterRequests, error: document.querySelector("#voiceError").textContent, state: document.querySelector("#voiceState").textContent }))));
      throw error;
    });
    await page.locator("#voiceStart").click();
  };
  await talk("nora", 1);
  await talk("theo", 2);
  await talk("nora", 3);
  const requests = await page.evaluate(() => window.characterRequests);
  assert.equal(requests[0].messages.length, 0);
  assert.equal(requests[1].messages.length, 0);
  assert.equal(requests[1].model, "gemma3:12b");
  assert.equal(requests[1].voice, "bm_george");
  assert.equal(requests[2].messages.length, 2);
  assert.ok(requests[2].messages.every((message) => message.content.includes("Nora")));
  await page.locator("#voiceAddProfile").click();
  await page.locator("#voiceProfileName").fill("Aster");
  await page.locator("#voiceProfileName").dispatchEvent("change");
  await page.locator("#voiceProfilePersonality").fill("Be a calm astronomy tutor.");
  await page.locator("#voiceProfilePersonality").dispatchEvent("change");
  await page.locator("#voiceChatModel").selectOption("gemma3:12b");
  const custom = await page.locator('.character-card[aria-pressed="true"]').getAttribute("data-profile");
  await page.locator("#voiceClose").click();
  await page.reload();
  await page.locator("#openVoice").click();
  assert.equal(await page.locator(".character-card").count(), 7);
  await page.locator('[data-profile="' + custom + '"]').click();
  assert.equal(await page.locator("#voiceChatModel").inputValue(), "gemma3:12b");
  assert.equal(await page.locator("#voiceProfilePersonality").inputValue(), "Be a calm astronomy tutor.");
  await talk(custom, 1);
  assert.equal(await page.evaluate(() => window.characterRequests.at(-1).model), "gemma3:12b");
  await page.locator("#voiceProfileEditor").evaluate((node) => { node.open = false; });
  await page.screenshot({ path: "outputs/characters-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "outputs/characters-mobile.png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await page.locator("#voiceDialog").evaluate((node) => node.scrollWidth > node.clientWidth), false);
  assert.deepEqual(errors, []);
  console.log("Character UI checks passed: independent histories, resuming profiles, voice/model choice, custom profiles, persistence and mobile layout.");
} finally { await browser.close(); }
