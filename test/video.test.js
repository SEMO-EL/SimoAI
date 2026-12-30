import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { VIDEO_MODELS, modelFilename } from "../src/video-models.js";
import { specialistVideoSettings, buildLtx23Workflow, buildWan14Workflow, buildKandinskyWorkflow } from "../src/video-workflows.js";

const schemas = JSON.parse(readFileSync(new URL("./fixtures/video-node-schemas.json", import.meta.url)));
const filesFor = (model) => Object.fromEntries(VIDEO_MODELS[model].files.map((entry) => [entry.key, entry.file || modelFilename(entry)]));
const builders = { "ltx-2.3": buildLtx23Workflow, "wan2.2-i2v-14b": buildWan14Workflow };

test("video workflows satisfy installed node input and link contracts", () => {
  for (const model of Object.keys(VIDEO_MODELS)) for (const quality of ["fast", "balanced", "quality"]) {
    const settings = specialistVideoSettings(model, { quality, seed: 0, frames: 49 });
    const workflow = model === "kandinsky-5-lite" ? buildKandinskyWorkflow("A paper boat", settings, filesFor(model)) : builders[model]("A paper boat", settings, "reference.png", filesFor(model));
    for (const [id, node] of Object.entries(workflow)) {
      const schema = schemas[node.class_type];
      assert.ok(schema, `Missing schema for ${node.class_type}`);
      for (const name of Object.keys(schema.input?.required || {})) assert.ok(Object.hasOwn(node.inputs, name), `${node.class_type}.${name} is required`);
      for (const [name, value] of Object.entries(node.inputs)) {
        assert.ok(Object.hasOwn(schema.input?.required || {}, name) || Object.hasOwn(schema.input?.optional || {}, name), `${node.class_type}.${name} is not supported`);
        if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string") {
          assert.ok(workflow[value[0]], `${id}.${name} links to a missing node`);
          const source = schemas[workflow[value[0]].class_type];
          assert.ok(value[1] < source.output.length, `${id}.${name} uses a missing output`);
        }
      }
    }
    assert.equal(workflow["91"].class_type, "SaveVideo");
    assert.equal(settings.seed, 0);
    assert.ok(settings.width * settings.height * settings.frames <= 25_600_000);
  }
});

test("distilled workflows use trained schedules and preserve reference frames", () => {
  const s = specialistVideoSettings("ltx-2.3", { quality: "quality", seed: 17 });
  const ltx = buildLtx23Workflow("A boat", s, "first.png", filesFor("ltx-2.3"));
  assert.equal(ltx["8"].inputs.image[0], "20");
  assert.equal(ltx["8"].inputs.width * 2, s.width);
  assert.equal(ltx["14"].inputs.sigmas.split(",").length, 9);
  assert.equal(ltx["34"].inputs.sigmas.split(",").length, 4);
  assert.deepEqual(ltx["90"].inputs.audio, ["81", 0]);
  assert.equal(ltx["32"].inputs.strength, 1);
  const wan = buildWan14Workflow("A boat", specialistVideoSettings("wan2.2-i2v-14b", {}), "first.png", filesFor("wan2.2-i2v-14b"));
  assert.equal(wan["8"].inputs.end_at_step, wan["11"].inputs.start_at_step);
  assert.equal(wan["11"].inputs.add_noise, "disable");
  assert.equal(wan["8"].inputs.cfg, 1);
  assert.equal(wan["21"].inputs.strength_model, 1);
  assert.throws(() => buildWan14Workflow("A boat", s, undefined, {}), /reference image/);
});

let ready = true;
const defaultPlan = { reason: "Animate a boat", tasks: [{ id: "clip", tool: "video", prompt: "A boat floating", reference: "none" }] };
let routePlan = defaultPlan;
const submitted = [];
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVAAAAABJRU5ErkJggg==";
const choices = (field, values) => ({ input: { required: { [field]: [values] } } });
function objectInfo() {
  const entries = Object.values(VIDEO_MODELS).flatMap((m) => m.files);
  const inFolder = (folder) => ready ? entries.filter((e) => e.folder === folder).map((e) => e.file || modelFilename(e)) : [];
  return { ...schemas,
    UNETLoader: choices("unet_name", inFolder("diffusion_models")),
    UnetLoaderGGUF: choices("unet_name", inFolder("diffusion_models")),
    DualCLIPLoader: choices("clip_name1", inFolder("text_encoders")),
    CLIPLoader: choices("clip_name", inFolder("text_encoders")),
    VAELoader: choices("vae_name", inFolder("vae")),
    LoraLoaderModelOnly: choices("lora_name", inFolder("loras")),
    LatentUpscaleModelLoader: choices("model_name", inFolder("latent_upscale_models"))
  };
}
const external = http.createServer(async (req, res) => {
  let raw = ""; for await (const chunk of req) raw += chunk;
  res.setHeader("Content-Type", "application/json");
  const send = (data) => res.end(JSON.stringify(data));
  if (req.url === "/object_info") return send(objectInfo());
  if (req.url === "/queue") return send({ queue_running: [], queue_pending: [] });
  if (req.url === "/free") return send({});
  if (req.url === "/api/ps") return send({ models: [] });
  if (req.url === "/api/chat") return send({ message: { content: JSON.stringify(routePlan) } });
  if (req.url === "/upload/image") return send({ name: "reference.png", type: "input" });
  if (req.url === "/prompt") { submitted.push(JSON.parse(raw).prompt); return send({ prompt_id: String(submitted.length) }); }
  if (req.url.startsWith("/history/")) {
    const id = req.url.split("/").at(-1);
    return send({ [id]: { status: { completed: true }, outputs: { "91": { videos: [{ filename: "test.mp4", type: "output" }] } } } });
  }
  res.statusCode = 404; send({ error: "Missing mock endpoint" });
});
external.listen(0, "127.0.0.1"); await once(external, "listening");
process.env.COMFYUI_BASE_URL = process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${external.address().port}`;
process.env.PORT = "0";
const { server } = await import("../src/server.js");
if (!server.listening) await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { server.closeAllConnections(); external.closeAllConnections(); await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => external.close(r))]); });

async function run(model, image = false, content = "A boat floating") {
  const response = await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, provider: "ollama", quality: "fast", seed: 42, messages: [{ role: "user", content, attachments: image ? [{ type: "image/png", preview: pixel }] : [] }] }) });
  assert.equal(response.status, 202);
  const job = await response.json();
  for (let attempt = 0; attempt < 300; attempt++) {
    const result = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
    if (["complete", "error"].includes(result.status)) return result;
    await delay(20);
  }
  throw new Error("Video job did not finish");
}

test("all three manual specialists return saved video through the shared queue", async () => {
  for (const model of Object.keys(VIDEO_MODELS)) {
    const status = await (await fetch(`${base}/api/video/status?model=${model}`)).json();
    assert.equal(status.ready, true);
    const result = await run(model, model === "wan2.2-i2v-14b");
    assert.equal(result.status, "complete", result.error);
    assert.equal(result.result.model, VIDEO_MODELS[model].name);
    assert.match(result.result.video, /^\/api\/generated-video\?/);
    assert.equal(result.result.settings.seed, 42);
  }
});

test("input restrictions and unavailable weights fail before GPU submission", async () => {
  const before = submitted.length;
  assert.match((await run("wan2.2-i2v-14b")).error, /reference image/);
  assert.match((await run("kandinsky-5-lite", true)).error, /generates video from text/);
  ready = false;
  try { assert.match((await run("ltx-2.3")).error, /not ready/); }
  finally { ready = true; }
  assert.equal(submitted.length, before);
});

test("Auto selects installed LTX-2.3 and runtime start respects external ComfyUI", async () => {
  const result = await run("auto");
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.result.outputs[0].result.model, "LTX-2.3 Distilled 1.1");
  const response = await fetch(`${base}/api/runtime/start`, { method: "POST" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).managed, false);
});

test("Auto applies video model and preset choices separately to each clip", async () => {
  const clip = { tool: "video", prompt: "A boat floating", reference: "attached" };
  routePlan = {
    reason: "Animate one image in two ways",
    tasks: [
      { ...clip, id: "wan", videoOptions: { model: "wan2.2-i2v-14b", seconds: 3, frame: "portrait" } },
      { ...clip, id: "ltx", videoOptions: { model: "ltx-2.3", quality: "quality", frame: "square" } }
    ]
  };
  const before = submitted.length;
  try {
    const job = await run("auto", true, "Animate this with Wan 14B for 3 seconds in portrait, then with LTX-2.3 on Detail in a square frame.");
    assert.equal(job.status, "complete", job.error);
    const [wan, ltx] = job.result.outputs.map((output) => {
      assert.equal(output.status, "complete", output.error);
      return output.result;
    });
    assert.equal(wan.model, VIDEO_MODELS["wan2.2-i2v-14b"].name);
    assert.equal(wan.mode, "image-to-video");
    assert.equal(wan.settings.preset, "fast");
    assert.equal(wan.settings.frames, 73);
    assert.ok(wan.settings.width < wan.settings.height);
    assert.equal(ltx.model, VIDEO_MODELS["ltx-2.3"].name);
    assert.equal(ltx.mode, "image-to-video");
    assert.equal(ltx.settings.preset, "quality");
    assert.equal(ltx.settings.frames, 49);
    assert.equal(ltx.settings.width, ltx.settings.height);
    assert.ok(Object.values(submitted[before + 1]).some((node) => node.class_type === "LTXVLatentUpsampler"));
  } finally { routePlan = defaultPlan; }
});

test("Auto reports an incompatible requested model without substituting another", async () => {
  routePlan = {
    reason: "Animate with the requested model",
    tasks: [{ id: "clip", tool: "video", prompt: "A boat floating", reference: "attached", videoOptions: { model: "kandinsky-5-lite" } }]
  };
  const before = submitted.length;
  try {
    const job = await run("auto", true, "Animate the attached image with Kandinsky 5 Lite.");
    assert.match(job.result.outputs[0].error, /generates video from text/);
    assert.equal(submitted.length, before);
  } finally { routePlan = defaultPlan; }
});

test("Auto keeps the conversation defaults when the router invents options", async () => {
  routePlan = {
    reason: "Animate the reference",
    tasks: [{ id: "clip", tool: "video", prompt: "A boat moving fast in detailed lighting", reference: "attached", videoOptions: { model: "wan2.2-i2v-14b", quality: "quality", seconds: 5, frame: "portrait" } }]
  };
  try {
    const job = await run("auto", true, "Animate the attached image with fast motion and detailed lighting.");
    const [output] = job.result.outputs;
    assert.equal(output.status, "complete", output.error);
    assert.equal(output.result.model, VIDEO_MODELS["ltx-2.3"].name);
    assert.equal(output.result.settings.preset, "fast");
    assert.equal(output.result.settings.frames, 49);
    assert.ok(output.result.settings.width > output.result.settings.height);
  } finally { routePlan = defaultPlan; }
});

test("older local generations remain readable and media traversal is rejected", async () => {
  const filename = `SimoAI_FLUX_${randomUUID()}_00001_.png`;
  const directory = new URL("../outputs/comfyui/output/SimoAI/", import.meta.url);
  const fixture = new URL(filename, directory);
  await mkdir(directory, { recursive: true });
  const bytes = Buffer.from(pixel.split(",")[1], "base64");
  await writeFile(fixture, bytes);
  try {
    const response = await fetch(`${base}/api/generated-image?filename=${filename}&subfolder=SimoAI&type=output`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    const invalid = await fetch(`${base}/api/generated-image?filename=${filename}&subfolder=../SimoAI&type=output`);
    assert.equal(invalid.status, 400);
  } finally { await unlink(fixture); }
});
