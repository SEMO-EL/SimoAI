import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const browser = await chromium.launch({ headless: !process.argv.includes("--headed"), executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const errors = [], titles = [], jobs = new Map(); let counter = 0, titleDone = false;
  let nativeOpen;
  let desktopMessages = [];
  await page.route("**/api/companion/profile", (route) => route.fulfill({ json: { ready: true } }));
  await page.route("**/api/companion/inbox?*", (route) => route.fulfill({ json: {
    active: false,
    messages: new URL(route.request().url()).searchParams.get("after") ? [] : desktopMessages
  } }));
  await page.route("**/api/companion/open", (route) => {
    nativeOpen = route.request().postDataJSON();
    return route.fulfill({ json: { shortcut: "Ctrl+Space" } });
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.voiceTracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = new AudioContext().createMediaStreamDestination().stream; window.voiceTracks.push(...stream.getTracks());
      if (window.deferMicrophone) await new Promise((resolve) => { window.resumeMicrophone = resolve; });
      return stream;
    };
    window.WebSocket = class {
      static OPEN = 1;
      constructor() { this.readyState = 1; this.bufferedAmount = 0; window.mockVoiceSocket = this; setTimeout(() => this.onopen?.(), 0); }
      send(raw) {
        if (typeof raw !== "string") return;
        const command = JSON.parse(raw);
        if (command.type === "start") {
          window.voiceStartPayload = command;
          setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "ready", model: command.model }) }), 20);
        }
      }
      close() { this.readyState = 3; this.onclose?.(); }
    };
  });
  await page.route("**/api/titles", async (route) => {
    titles.push(route.request().postDataJSON());
    const id = "title-" + ++counter; jobs.set(id, { title: true });
    await route.fulfill({ json: { id, status: "queued" } });
  });
  await page.route("**/api/jobs", async (route) => {
    const id = "answer-" + ++counter;
    const result = { message: { content: "The area is $A = \\pi r^2$.\n\n```js\nconst area = Math.PI * r ** 2;\n```" }, model: "qwen3:14b" };
    jobs.set(id, { result }); await route.fulfill({ json: { id, status: "queued" } });
  });
  await page.route("**/api/jobs/*", async (route) => {
    const id = route.request().url().split("/").at(-1), job = jobs.get(id);
    if (route.request().method() === "DELETE") return route.fulfill({ json: { id, status: "cancelled" } });
    await route.fulfill({ json: job?.title ? { id, status: titleDone ? "complete" : "running", result: { title: "Understanding circle area", model: "qwen3:0.6b" } } : { id, status: "complete", result: job?.result } });
  });
  await page.goto("http://127.0.0.1:3000");
  await page.locator(".welcome-core").waitFor();
  await page.locator(".empty-state").evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  await page.screenshot({ path: "outputs/hud-desktop.png" });
  await page.locator("#motionToggle").click();
  assert.equal(await page.locator(".ring-outer").first().evaluate((node) => getComputedStyle(node).animationName), "none");
  await page.reload(); await page.locator(".welcome-core").waitFor();
  assert.equal(await page.locator("#motionToggle").getAttribute("aria-pressed"), "false");
  const ask = async (prompt) => { await page.locator("#messageInput").fill(prompt); await page.locator("#chatForm").evaluate((form) => form.requestSubmit()); };
  await ask("Explain the area of a circle for a beginner");
  await page.locator(".message.assistant").waitFor();
  assert.equal(titles.length, 1); assert.equal(titles[0].firstMessage, "Explain the area of a circle for a beginner");
  assert.equal(await page.locator("#titlePending").isVisible(), true);
  titleDone = true;
  await page.waitForFunction(() => document.getElementById("conversationTitle").textContent === "Understanding circle area");
  await ask("And if the radius is three?"); await page.locator(".message.assistant").nth(1).waitFor();
  assert.equal(titles.length, 1, "Only the first message should name the conversation");
  await page.reload(); await page.locator(".message.assistant").nth(1).waitFor();
  assert.equal(await page.locator("#conversationTitle").textContent(), "Understanding circle area");
  await page.screenshot({ path: "outputs/hud-conversation.png" });
  await page.locator("#newChat").click(); titleDone = false;
  await ask("Name this chat after the first message"); await page.locator(".message.assistant").waitFor();
  page.once("dialog", (dialog) => dialog.accept("My own title"));
  await page.locator("#renameChat").click(); titleDone = true;
  await page.waitForTimeout(1200);
  assert.equal(await page.locator("#conversationTitle").textContent(), "My own title");
  await page.locator("#openCompanion").click();
  await page.waitForFunction(() => document.getElementById("statusLabel").textContent === "Companion open");
  assert.equal(nativeOpen.profile.id, "nora");
  assert.equal(await page.evaluate(() => !!window.documentPictureInPicture?.window), false);
  desktopMessages = ["user", "assistant"].map((role, index) => ({
    desktopId: "desktop-" + index, characterId: "nora", characterName: "Nora", role,
    voice: true, model: "qwen3:8b", createdAt: Date.now(),
    content: index ? "The desktop reply." : "The desktop question."
  }));
  await page.locator(".conversation-item").filter({ hasText: "qwen3:8b" }).click({ timeout: 10000 });
  await page.getByText("The desktop reply.").waitFor();
  await page.reload();
  await page.getByText("The desktop reply.").waitFor();
  assert.equal(await page.getByText("The desktop reply.").count(), 1);
  await page.unroute("**/api/companion/open");
  await page.route("**/api/companion/open", (route) => route.fulfill({ status: 501, json: { error: "Windows companion unavailable" } }));
  await page.locator("#openCompanion").click();
  await page.waitForFunction(() => Boolean(window.documentPictureInPicture?.window));
  const companion = context.pages().find((entry) => entry !== page);
  assert.ok(companion, "Chrome did not expose the companion window");
  await companion.setViewportSize({ width: 340, height: 550 });
  await companion.locator("#voiceStart").waitFor();
  await companion.waitForFunction(() => [...document.fonts].some((face) => face.family === "Space Grotesk" && face.status === "loaded"));
  assert.equal(await companion.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(10, 22, 32)");
  assert.ok(await companion.locator("#voiceDialog").evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await companion.screenshot({ path: "outputs/hud-companion-idle.png" });
  await companion.locator("#companionCharacter").selectOption("elise");
  await companion.locator("#voiceStart").click();
  await companion.waitForFunction(() => document.getElementById("voiceVisual").dataset.state === "listening");
  assert.equal(await page.evaluate(() => window.voiceStartPayload.assistantName), "Élise");
  await page.bringToFront();
  await page.evaluate(() => {
    const emit = (data) => window.mockVoiceSocket.onmessage({ data: JSON.stringify(data) });
    emit({ type: "user", text: "Bonjour, explique-moi les étoiles.", turn: 1 });
    emit({ type: "reply", text: "Les étoiles sont de grandes sphères de gaz chaud.", turn: 1 });
    emit({ type: "reply_done", text: "Les étoiles sont de grandes sphères de gaz chaud.", turn: 1 });
  });
  assert.match(await companion.locator("#voiceAnswerCaption").textContent(), /étoiles/);
  await companion.screenshot({ path: "outputs/hud-companion-active.png" });
  await companion.locator("#companionCompact").click();
  await companion.setViewportSize({ width: 260, height: 350 });
  assert.equal(await companion.locator("#companionCompact").getAttribute("aria-pressed"), "true");
  assert.ok(await companion.locator("#voiceStart").isVisible());
  await companion.screenshot({ path: "outputs/hud-companion-mini.png" });
  await companion.locator("#companionCompact").click();
  await companion.setViewportSize({ width: 340, height: 550 });
  await companion.locator("#voicePopout").click();
  await page.locator("#voiceDialog[open]").waitFor();
  assert.equal(await page.locator("#voiceStart").getAttribute("data-active"), "true", "Docking must preserve the voice session");
  await page.locator("#voicePopout").click();
  await page.waitForFunction(() => Boolean(window.documentPictureInPicture?.window));
  const again = context.pages().find((entry) => entry !== page);
  await again.setViewportSize({ width: 340, height: 550 });
  await again.locator("#voiceClose").click();
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
  assert.equal(await page.evaluate(() => window.voiceTracks.every((track) => track.readyState === "ended")), true);
  assert.equal(await page.locator("#voiceStart").getAttribute("data-active"), "false");
  await page.locator("#openCompanion").click();
  await page.waitForFunction(() => Boolean(window.documentPictureInPicture?.window));
  const pending = context.pages().find((entry) => entry !== page);
  await pending.setViewportSize({ width: 340, height: 550 });
  await page.evaluate(() => { window.deferMicrophone = true; });
  await pending.locator("#voiceStart").click();
  await page.waitForFunction(() => Boolean(window.resumeMicrophone));
  await pending.locator("#voiceClose").click();
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
  await page.evaluate(() => { window.deferMicrophone = false; });
  await page.locator("#openCompanion").click();
  await page.waitForFunction(() => Boolean(window.documentPictureInPicture?.window));
  const restarted = context.pages().find((entry) => entry !== page);
  await restarted.setViewportSize({ width: 340, height: 550 });
  await restarted.locator("#voiceStart").click();
  await restarted.waitForFunction(() => document.getElementById("voiceVisual").dataset.state === "listening");
  await page.evaluate(() => window.resumeMicrophone());
  await page.waitForFunction(() => window.voiceTracks.slice(0, -1).every((track) => track.readyState === "ended"));
  assert.equal(await restarted.locator("#voiceStart").getAttribute("data-active"), "true");
  await restarted.locator("#voiceClose").click();
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
  assert.equal(await page.evaluate(() => window.voiceTracks.every((track) => track.readyState === "ended")), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= 1);
  assert.equal(await page.locator(".sidebar").evaluate((node) => node.inert), true);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: "outputs/hud-mobile.png" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.locator(".core-ring").first().evaluate((node) => getComputedStyle(node).animationName), "none");
  assert.deepEqual(errors, []);
  console.log("HUD checks passed: title generation/persistence/rename races, motion preferences, real PiP window, compact view, docking and microphone cleanup including delayed permission results.");
} finally { await browser.close(); }
