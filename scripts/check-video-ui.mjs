import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const base = process.env.SIMOAI_TEST_URL || "http://127.0.0.1:3000";
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base);
    if (viewport.width < 600) await page.locator("#toggleSidebar").click();
    for (const model of ["ltx-2.3", "wan2.2-i2v-14b", "kandinsky-5-lite"]) {
      const status = page.waitForResponse((response) => response.url().includes(`/api/video/status?model=${model}`));
      await page.locator("#model").selectOption(model);
      await status;
      assert.equal(await page.locator("#sendLabel").textContent(), "Generate");
      assert.equal(await page.locator("#generationOptions").isVisible(), true);
      if (model === "kandinsky-5-lite") assert.equal(await page.locator("#attachButton").isVisible(), false);
      if (model === "wan2.2-i2v-14b") assert.equal(await page.locator("#sendButton").isDisabled(), true);
    }
    const ltxStatus = page.waitForResponse((response) => response.url().includes("/api/video/status?model=ltx-2.3"));
    await page.locator("#model").selectOption("ltx-2.3");
    await ltxStatus;
    await page.waitForFunction(() => !document.querySelector("#statusHelp").textContent.includes("kandinsky5lite"));
    await page.screenshot({ path: `outputs/video-sidebar-${viewport.width}.png`, fullPage: true });
    if (viewport.width < 600) await page.locator("#closeSidebar").click({ position: { x: viewport.width - 8, y: 40 } });
    await page.locator("#generationOptions summary").click();
    await page.locator("#videoQuality").selectOption("quality");
    await page.locator("#videoSeed").fill("42");
    await page.locator("#videoSeed").dispatchEvent("change");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#videoSeed").value === "42");
    assert.equal(await page.locator("#model").inputValue(), "ltx-2.3");
    assert.equal(await page.locator("#videoQuality").inputValue(), "quality");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.screenshot({ path: `outputs/video-chat-${viewport.width}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await context.close();
  }
  const migration = await browser.newContext();
  await migration.addInitScript(() => localStorage.setItem("simo-ai-state-v1", JSON.stringify({
    assistantName: "SimoAI", activeChatId: "previous-ltx", chats: [{
      id: "previous-ltx", title: "Previous conversation", provider: "ollama", model: "ltx-2.5",
      generation: { seed: "99", quality: "quality", frames: 73 },
      messages: [{ role: "user", content: "Keep this conversation" }, { role: "assistant", content: "Previous answer" }]
    }]
  })));
  const previous = await migration.newPage();
  await previous.goto(base);
  await previous.waitForFunction(() => document.querySelector("#model").value === "ltx-2.3");
  assert.equal(await previous.locator("#conversationTitle").textContent(), "Previous conversation");
  assert.equal(await previous.locator(".message").count(), 2);
  assert.equal(await previous.locator("#videoSeed").inputValue(), "99");
  assert.equal(await previous.locator("#videoQuality").inputValue(), "quality");
  await migration.close();
  let generated = [];
  try { generated = JSON.parse(await readFile(new URL("../outputs/video-tests/results.json", import.meta.url), "utf8")).results.filter((entry) => entry.status === "complete"); } catch {}
  if (generated.length) {
    const playback = [];
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport });
      await context.addInitScript((records) => localStorage.setItem("simo-ai-state-v1", JSON.stringify({
        assistantName: "SimoAI", activeChatId: records[0].id,
        chats: records.map((entry) => ({ id: entry.id, title: entry.id, provider: "ollama", model: entry.model, messages: [
          { role: "user", content: entry.prompt },
          { role: "assistant", content: "", model: entry.name, video: entry.media, settings: entry.settings }
        ] }))
      })), generated);
      const page = await context.newPage();
      await page.goto(base);
      for (const entry of generated) {
        if (viewport.width < 600) await page.locator("#toggleSidebar").click();
        await page.locator("#conversationList button").filter({ hasText: entry.id }).click();
        const video = page.locator("video.generated-video");
        await page.waitForFunction(() => { const video = document.querySelector("video.generated-video"); return video && video.readyState >= 2 && video.videoWidth > 0; });
        await video.evaluate(async (element) => { element.muted = true; await element.play(); });
        await page.waitForFunction(() => document.querySelector("video.generated-video").currentTime > 0.2);
        const dimensions = await video.evaluate((element) => { element.pause(); return { width: element.videoWidth, height: element.videoHeight, displayWidth: element.clientWidth }; });
        assert.equal(dimensions.width, entry.settings.width);
        assert.equal(dimensions.height, entry.settings.height);
        assert.ok(dimensions.displayWidth <= viewport.width);
        await video.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `outputs/video-tests/${entry.id}-playback-${viewport.width}.png`, fullPage: true });
        playback.push({ id: entry.id, viewport: viewport.width, ...dimensions, played: true });
      }
      await context.close();
    }
    await writeFile(new URL("../outputs/video-tests/browser-playback.json", import.meta.url), JSON.stringify(playback, null, 2));
    console.log(`Verified playback of ${generated.length} real videos on desktop and mobile.`);
  }
  console.log("Desktop/mobile video controls, history migration, settings persistence and layout passed.");
} finally { await browser.close(); }
