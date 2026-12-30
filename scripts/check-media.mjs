import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3010";
const imageUrl = "/api/generated-image?filename=FLUX_00001_.png&subfolder=SimoAI&type=output";
const videoUrl = "/api/generated-video?filename=Wan_00001_.mp4&subfolder=SimoAI&type=output";
const response = await fetch(`${base}${imageUrl}`);
assert.equal(response.ok, true);
const buffer = Buffer.from(await response.arrayBuffer());
const browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base);
  await page.locator("#model").selectOption("wan2.2-ti2v-5b");
  await page.locator("#fileInput").setInputFiles({ name: "reference.png", mimeType: "image/png", buffer });
  await page.locator("#attachmentTray img").waitFor();
  let submitted;
  await page.route("**/api/jobs", (route) => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ id: "media-test", status: "queued", stage: "Waiting", createdAt: Date.now() }) });
  });
  await page.route("**/api/jobs/media-test", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "complete", result: { model: "Wan 2.2 TI2V 5B", image: imageUrl, video: videoUrl, imageWidth: 832, imageHeight: 480, mode: "image-to-video", prompt: "Slow camera push-in." } }) }));
  await page.locator("#messageInput").fill("Slow camera push-in.");
  await page.locator("#sendButton").click();
  await page.locator("video").waitFor();
  assert.ok(submitted.messages.at(-1).attachments[0].preview.startsWith("data:image/png;base64,"));
  assert.ok(submitted.sourceWidth > 0 && submitted.sourceHeight > 0);
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  const metadata = await page.locator("video").evaluate(async (video) => {
    video.muted = true;
    await video.play();
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, paused: video.paused };
  });
  assert.equal(metadata.width, 640);
  assert.equal(metadata.height, 384);
  assert.ok(metadata.duration > 2 && !metadata.paused);
  await page.getByRole("button", { name: "Animate", exact: true }).click();
  await page.locator("#attachmentTray img").waitFor();
  assert.equal(await page.locator("#model").inputValue(), "wan2.2-ti2v-5b");
  console.log("Media checks passed: reference upload, source dimensions, real MP4 playback, Animate action.");
} finally { await browser.close(); }
