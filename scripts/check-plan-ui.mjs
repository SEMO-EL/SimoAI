import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve("playwright", { paths: ["C:/Users/YOUR_NAME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"] }));
const base = process.env.SIMOAI_TEST_URL || "http://localhost:3000";
const fixture = JSON.parse(await readFile("outputs/auto-acceptance.json", "utf8"));
assert.ok(fixture.outputs.every((output) => output.status === "complete"));
const browser = await chromium.launch({ headless: true, executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let status = "running";
  await page.route("**/api/jobs", (route) => route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ id: "plan-ui", status: "queued", stage: "Planning", createdAt: Date.now() }) }));
  await page.route("**/api/jobs/plan-ui", (route) => {
    if (route.request().method() === "DELETE") status = "cancelled";
    const outputs = status === "complete" ? fixture.outputs : fixture.outputs.slice(0, 1);
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "plan-ui", status, stage: "Rendering", createdAt: Date.now(), outputs, taskPlan: fixture.outputs.map((task, i) => ({ ...task, status: i === 0 ? "complete" : "running" })), ...(status === "complete" ? { result: fixture } : {}) }) });
  });
  await page.goto(base);
  const mathSafety = await page.evaluate(async () => {
    const { renderMarkdown } = await import("/markdown.js");
    const element = document.createElement("div");
    renderMarkdown(element, String.raw`Inline \(r^2\), $ r $.

\[A = \pi r^2\]

<script>window.UNSAFE_MATH=true</script>

$\href{javascript:alert(1)}{bad}$

` + "`$literal$`" );
    return { formulas: element.querySelectorAll(".katex").length, script: Boolean(element.querySelector("script")), dangerousLink: Boolean(element.querySelector('a[href^="javascript:"]')), unsafe: Boolean(window.UNSAFE_MATH) };
  });
  assert.equal(mathSafety.formulas, 4);
  assert.equal(mathSafety.script || mathSafety.dangerousLink || mathSafety.unsafe, false);
  await page.locator("#messageInput").fill("Explain the formula, draw a circle and animate it");
  await page.locator("#sendButton").click();
  await page.locator(".message.assistant .katex").first().waitFor();
  assert.equal(await page.locator(".message.assistant .katex").count(), 4);
  assert.equal(await page.locator(".generated-video").count(), 0);
  assert.ok(await page.locator("#stopButton").isVisible());
  status = "complete";
  await page.locator(".generated-video").waitFor();
  await page.waitForFunction(() => document.querySelector(".generated-image")?.naturalWidth === 1024 && document.querySelector("video")?.readyState >= 1);
  assert.equal(await page.locator(".message.assistant").count(), 3);
  await page.locator("video").evaluate(async (video) => { await video.play(); });
  await page.waitForTimeout(600);
  assert.ok(await page.locator("video").evaluate((video) => video.currentTime > 0));
  await page.locator("video").evaluate((video) => video.pause());
  await page.screenshot({ path: "outputs/desktop-plan.png", fullPage: true });
  await page.reload();
  await page.locator(".generated-video").waitFor();
  assert.equal(await page.locator(".message.assistant").count(), 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  assert.ok(await page.locator(".sidebar").evaluate((node) => node.getBoundingClientRect().right <= 0));
  await page.screenshot({ path: "outputs/mobile-plan.png", fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  status = "running";
  await page.locator("#messageInput").fill("Second combined request");
  await page.locator("#sendButton").click();
  await page.waitForFunction(() => document.querySelectorAll(".message.assistant").length === 4);
  await page.locator("#stopButton").click();
  await page.getByText("Stopped. Completed results are kept above.", { exact: true }).waitFor();
  assert.equal(await page.locator(".message.assistant").count(), 5);
  assert.deepEqual(errors, []);
  const media = await fetch(new URL(fixture.outputs[2].result.video, base), { headers: { Range: "bytes=0-99" } });
  assert.equal(media.status, 206);
  assert.equal((await media.arrayBuffer()).byteLength, 100);
  assert.equal(media.headers.get("cache-control"), "no-store");
  console.log("Plan UI passed: early answer, formulas, three outputs, playback, reload, cancellation, mobile overflow, byte ranges.");
} finally { await browser.close(); }
