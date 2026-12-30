import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { LTX_MODEL_FILES } from "../src/ltx.js";

let zReady = false;
const chats = [];
const workflows = [];
let plan;
let badRouter = false;
let freeCount = 0;
let queueBusy = false;
let ltxReady = false;
let titleResponse = { title: '  "Circle area explained."  ' };
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const choices = (field, files) => ({ input: { required: { [field]: [files] } } });
const withChoices = (base, field, files) => ({ ...base, input: { ...base.input, required: { ...base.input?.required, [field]: [files] } } });
const ltxSchemas = JSON.parse(readFileSync(new URL("./fixtures/ltx-node-schemas.json", import.meta.url), "utf8"));
const objectInfo = {
  UNETLoader: choices("unet_name", ["wan2.2_ti2v_5B_fp16.safetensors", "wan2.2_ti2v_5B_fp16_simoai.safetensors", "qwen_image_2.1_int8_convrot.safetensors"]),
  CLIPLoader: choices("clip_name", ["umt5_xxl_fp8_e4m3fn_scaled_simoai.safetensors", "qwen3vl_8b_int8_convrot.safetensors"]),
  VAELoader: choices("vae_name", ["wan2.2_vae.safetensors", "qwen_image_2.1_vae_bf16.safetensors"]),
  QwenImage21Cache: {}, TextEncodeQwenImage21: {}, EmptyLatentImage: {},
  CheckpointLoaderSimple: choices("ckpt_name", ["flux1-schnell-fp8.safetensors"]),
  ...Object.fromEntries(["Wan22ImageToVideoLatent", "ModelSamplingSD3", "SaveVideo", "CreateVideo", "LoadImage", "CLIPTextEncode", "KSampler", "VAEDecodeTiled", "VAEDecode", "SaveImage"].map((name) => [name, {}]))
};
async function mock(req, res) {
  let raw = ""; for await (const chunk of req) raw += chunk;
  const send = (value) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); };
  if (req.url === "/api/chat") {
    const body = JSON.parse(raw); chats.push(body);
    if (body.model === "qwen3:0.6b") return send({ message: { content: JSON.stringify(titleResponse) } });
    return send({ message: { content: body.format ? badRouter ? "invalid JSON" : JSON.stringify(plan) : "A clear answer from the selected specialist." } });
  }
  if (req.url === "/api/tags") return send({ models: ["qwen3:14b", "qwen3-coder:30b", "gemma3:12b"].map((name) => ({ name })) });
  if (req.url === "/api/ps") return send({ models: [] });
  if (req.url === "/object_info") return send({
    ...objectInfo,
    ...Object.fromEntries(Object.entries(ltxSchemas).map(([name, schema]) => [name, { ...objectInfo[name], ...schema }])),
    ...(zReady ? {
      ModelSamplingAuraFlow: {}, ConditioningZeroOut: {}, EmptySD3LatentImage: {},
      UNETLoader: withChoices(objectInfo.UNETLoader, "unet_name", ["z_image_turbo_nvfp4.safetensors"]),
      CLIPLoader: withChoices(objectInfo.CLIPLoader, "clip_name", ["qwen_3_4b_fp4_mixed.safetensors"]),
      VAELoader: withChoices(objectInfo.VAELoader, "vae_name", ["ae.safetensors"])
    } : {}),
    ...(ltxReady ? {
      UNETLoader: withChoices(objectInfo.UNETLoader, "unet_name", [...objectInfo.UNETLoader.input.required.unet_name[0], LTX_MODEL_FILES.diffusion]),
      CLIPLoader: withChoices(objectInfo.CLIPLoader, "clip_name", [...objectInfo.CLIPLoader.input.required.clip_name[0], LTX_MODEL_FILES.encoder]),
      VAELoader: withChoices(objectInfo.VAELoader, "vae_name", [...objectInfo.VAELoader.input.required.vae_name[0], LTX_MODEL_FILES.videoVae, LTX_MODEL_FILES.audioVae]),
      LatentUpscaleModelLoader: withChoices(ltxSchemas.LatentUpscaleModelLoader, "model_name", [LTX_MODEL_FILES.upscaler])
    } : {})
  });
  if (req.url === "/queue") return send({ queue_running: queueBusy ? [[0, "someone-elses-prompt"]] : [], queue_pending: [] });
  if (req.url === "/free") { freeCount++; return send({}); }
  if (req.url === "/upload/image") return send({ name: "reference.png", type: "input", subfolder: "" });
  if (req.url === "/prompt") {
    workflows.push(JSON.parse(raw).prompt); return send({ prompt_id: String(workflows.length) });
  }
  if (req.url.startsWith("/history/")) {
    const id = req.url.split("/").at(-1); const workflow = workflows[Number(id) - 1]; const image = Boolean(workflow["9"]?.class_type === "SaveImage"); const ltx = Boolean(workflow["901"]?.class_type === "SaveVideo");
    const saved = { filename: image ? "generated.png" : "generated.mp4", subfolder: "SimoAI", type: "output" };
    const outputs = { [image ? "9" : ltx ? "901" : "11"]: { [image ? "images" : "videos"]: [saved] } };
    return send({ [id]: { status: { completed: true }, outputs } });
  }
  if (req.url.startsWith("/view?")) { res.setHeader("Content-Type", "image/png"); res.end(Buffer.from(pixel.split(",")[1], "base64")); return; }
  res.statusCode = 404; return send({ error: "Missing mock endpoint" });
}
const external = http.createServer((req, res) => mock(req, res).catch((error) => { console.error(error.stack); res.statusCode = 500; res.end(error.message); }));
external.listen(0, "127.0.0.1"); await once(external, "listening");
const url = `http://127.0.0.1:${external.address().port}`;
process.env.OLLAMA_BASE_URL = url;
process.env.COMFYUI_BASE_URL = url;
process.env.PORT = "0";
const { server } = await import("../src/server.js");
if (!server.listening) await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { server.closeAllConnections(); external.closeAllConnections(); await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => external.close(resolve))]); });

function route(value, extra = {}) {
  return { reason: "Selected specialists", tasks: value === "image_video" ? [
    {id:"image",tool:"image",prompt:"A greenhouse beside a lake",reference:"none"},
    {id:"clip",tool:"video",prompt:"Animate the greenhouse with drifting mist",reference:"image"}
  ] : [{id:"task",tool:value,prompt:"Complete the requested task",reference:extra.usePreviousImage?"previous":extra.attached?"attached":"none"}] };
}
const resultOf = (job) => job.result.outputs.at(-1).result;
async function job(body) {
  const response = await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "ollama", model: "auto", messages: [{ role: "user", content: "A request" }], ...body }) });
  assert.equal(response.status, 202); const created = await response.json();
  for (let attempt = 0; attempt < 400; attempt++) {
    const current = await (await fetch(`${base}/api/jobs/${created.id}`)).json();
    if (["complete", "error", "cancelled"].includes(current.status)) return current;
    await delay(20);
  }
  throw new Error("Test job timed out");
}

test("small-model titles are queued independently, cleaned, bounded and unloaded", async () => {
  const firstMessage = "Explain the area of a circle";
  const response = await fetch(base + "/api/titles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstMessage }) });
  assert.equal(response.status, 202);
  const created = await response.json(); let result;
  for (let attempt = 0; attempt < 100; attempt++) {
    result = await (await fetch(base + "/api/jobs/" + created.id)).json();
    if (["complete", "error"].includes(result.status)) break;
    await delay(20);
  }
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.result.title, "Circle area explained");
  const call = chats.at(-1);
  assert.equal(call.model, "qwen3:0.6b"); assert.equal(call.messages.at(-1).content, firstMessage);
  assert.equal(call.options.num_ctx, 2048); assert.equal(call.options.num_gpu, 0); assert.equal(call.keep_alive, 0);
  for (const firstMessage of ["", "x".repeat(5001)]) {
    const invalid = await fetch(base + "/api/titles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstMessage }) });
    assert.equal(invalid.status, 400);
  }
});

test("Auto delegates coding to Qwen3-Coder with bounded context and unload", async () => {
  plan = route("coding");
  const result = await job({}); assert.equal(result.status, "complete"); assert.equal(resultOf(result).model, "qwen3-coder:30b");
  const call = chats.at(-1); assert.equal(call.keep_alive, 0); assert.equal(call.options.num_ctx, 16384); assert.equal(call.options.num_predict, 8192); assert.equal(call.think, false);
  if (process.platform === "win32") { assert.equal(call.options.num_gpu, 24); assert.equal(call.options.num_batch, 32); }
});
test("Auto sends scanned PDFs to vision and combines vision with coding", async () => {
  const messages = [{ role: "user", content: "Read this", attachments: [{ name: "scan.pdf", type: "application/pdf", pages: [pixel], scanned: true }] }];
  plan = route("chat"); const vision = await job({ messages }); assert.equal(resultOf(vision).model, "gemma3:12b"); assert.equal(chats.at(-1).messages.at(-1).images.length, 1);
  plan = route("coding",{attached:true}); const coding = await job({ messages }); assert.equal(resultOf(coding).model, "qwen3-coder:30b"); assert.match(chats.at(-1).messages.at(-1).content, /Visual reference/);
});

test("a manually chosen vision model receives image and scanned-PDF pixels with bounded context", async () => {
  const model = "gemma3:12b";
  const messages = [{ role: "user", content: "Read these references", attachments: [
    { name: "picture.png", type: "image/png", preview: pixel },
    { name: "scan.pdf", type: "application/pdf", pages: [pixel], scanned: true }
  ] }];
  const result = await job({ model, messages });
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.result.model, model);
  const call = chats.at(-1);
  assert.equal(call.model, model);
  assert.equal(call.messages.at(-1).images.length, 2);
  assert.equal(call.options.num_ctx, 8192);
  assert.equal(call.keep_alive, 0);
});
test("Auto builds a Qwen first frame then image-conditioned Wan with source aspect", async () => {
  const before = freeCount;
  plan = route("image_video"); const result = await job({ quality: "fast", aspect: "source", imageWidth: 832, imageHeight: 1216, frames: 49, seed: 7, enhance: false });
  assert.equal(result.status, "complete"); assert.ok(result.result.outputs[0].result.image); assert.ok(resultOf(result).video);
  const workflow = workflows.at(-1); assert.deepEqual(workflow["6"].inputs.start_image, ["12", 0]); assert.equal(workflow["12"].inputs.image, "reference.png [input]");
  assert.equal(workflow["1"].inputs.unet_name, "wan2.2_ti2v_5B_fp16_simoai.safetensors");
  assert.ok(resultOf(result).settings.height <= 640); assert.equal(resultOf(result).settings.seed, 7);
  assert.ok(freeCount >= before + 3, "Idle Comfy models should be released before routing and after each generation.");
});
test("generation cleanup leaves another user's ComfyUI queue alone", async () => {
  const before = freeCount;
  queueBusy = true;
  try {
    const result = await job({ model: "flux.1-schnell", messages: [{ role: "user", content: "A quiet lake" }] });
    assert.equal(result.status, "complete");
    assert.equal(freeCount, before);
    assert.doesNotMatch(workflows.at(-1)["9"].inputs.filename_prefix, /[\\/]/);
  } finally { queueBusy = false; }
});

test("Qwen-Image 2.1 is selectable and runs through its local ComfyUI workflow", async () => {
  const status = await (await fetch(`${base}/api/qwen-image/status`)).json();
  assert.equal(status.ready, true, JSON.stringify(status));
  const result = await job({ model: "qwen-image-2.1", imageWidth: 1216, imageHeight: 832, messages: [{ role: "user", content: "A blue paper crane" }] });
  assert.equal(result.status, "complete");
  assert.equal(result.result.model, "Qwen-Image 2.1");
  assert.equal(result.result.imageWidth, 1216);
  assert.equal(workflows.at(-1)["1"].inputs.unet_name, "qwen_image_2.1_int8_convrot.safetensors");
  assert.equal(workflows.at(-1)["9"].class_type, "SaveImage");
});
test("LTX-2.5 status gates use and builds text-to-video plus image-to-video workflows", async () => {
  const before = await (await fetch(`${base}/api/ltx/status`)).json();
  assert.equal(before.ready, false);
  ltxReady = true;
  try {
  const ready = await (await fetch(`${base}/api/ltx/status`)).json();
  assert.equal(ready.ready, true, JSON.stringify(ready));

  const text = await job({ model: "ltx-2.5", quality: "fast", frames: 49, seed: 11, enhance: false, messages: [{ role: "user", content: "A red boat crossing a lake" }] });
  assert.equal(text.status, "complete", JSON.stringify(text));
  assert.equal(text.result.model, "LTX-2.5");
  let workflow = workflows.at(-1);
  assert.equal(workflow["901"].class_type, "SaveVideo");
  assert.equal(workflow["344"].class_type, "SamplerCustomAdvanced");
  assert.equal(workflow["368"].class_type, "SamplerCustomAdvanced");
  assert.equal(workflow["339"].inputs.noise_seed, 11);

  const image = await job({ model: "ltx-2.5", quality: "fast", frames: 49, enhance: false, messages: [{ role: "user", content: "Animate the image", prompt: "Animate the image", attachments: [{ name: "reference.png", type: "image/png", preview: pixel, width: 640, height: 480 }] }] });
  assert.equal(image.status, "complete", JSON.stringify(image));
  assert.equal(image.result.mode, "image-to-video");
  workflow = workflows.at(-1);
  assert.equal(workflow["900"].class_type, "LoadImage");
  assert.equal(workflow["351"].class_type, "ImageScale");
  assert.equal(workflow["351"].inputs.image[0], "900");
  assert.equal(workflow["357"].class_type, "LTXVImgToVideoInplace");
  } finally { ltxReady = false; }
});
test("Auto reuses a generated image only when router explicitly requests it", async () => {
  plan = route("video", { usePreviousImage: true });
  const result = await job({ enhance: false, messages: [{ role: "assistant", content: "", image: "/api/generated-image?filename=generated.png&subfolder=SimoAI&type=output", imageWidth: 832, imageHeight: 1216 }, { role: "user", content: "Animate this image" }] });
  assert.equal(result.status, "complete"); assert.equal(resultOf(result).mode, "image-to-video");
});
test("invalid router decisions fail visibly without silently running a model", async () => {
  badRouter = true; const result = await job({}); badRouter = false;
  assert.equal(result.status, "error"); assert.match(result.error, /valid task plan/);
  const response = await fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); assert.equal(response.status, 400);
});

test("written answer, picture and independent video all survive one Auto request", async () => {
  plan={reason:"Three requested deliverables",tasks:[
    {id:"answer",tool:"chat",prompt:"Explain the area formula",reference:"none"},
    {id:"picture",tool:"image",prompt:"A blue circle on white",reference:"none"},
    {id:"video",tool:"video",prompt:"A dot expands to a circle",reference:"none"}
  ]};
  const result=await job({enhance:false});
  assert.equal(result.status,"complete");
  assert.deepEqual(result.result.outputs.map(o=>o.tool),["chat","image","video"]);
  assert.match(result.result.outputs[0].result.message.content,/clear answer/);
  assert.equal(workflows.at(-1)["12"],undefined,"An independent video must not be conditioned on the requested final image.");
  assert.match(workflows.at(-1)["11"].inputs.filename_prefix,/Wan_[a-f0-9-]{36}/);
});

test("plain Auto chat does not invoke image or video generation", async () => {
  const before=workflows.length;plan=route("chat");
  const result=await job({messages:[{role:"user",content:"What is the area of a circle?"}]});
  assert.equal(result.result.outputs.length,1);
  assert.equal(resultOf(result).model,"qwen3:14b");
  assert.equal(workflows.length,before);
});

test("Z-Image Turbo validates installation and works through the normal image queue", async () => {
  assert.equal((await (await fetch(base + "/api/z-image/status")).json()).ready, false);
  zReady = true;
  try {
    const status = await (await fetch(base + "/api/z-image/status")).json();
    assert.equal(status.ready, true, JSON.stringify(status));
    const result = await job({ model: "z-image-turbo", imageWidth: 832, imageHeight: 1216, messages: [{ role: "user", content: "A blue paper crane" }] });
    assert.equal(result.status, "complete", result.error);
    assert.equal(result.result.model, "Z-Image Turbo");
    assert.equal(result.result.imageWidth, 832);
    assert.equal(result.result.imageHeight, 1216);
    assert.equal(workflows.at(-1)["1"].inputs.unet_name, "z_image_turbo_nvfp4.safetensors");
    assert.equal(workflows.at(-1)["6"].class_type, "EmptySD3LatentImage");
    assert.equal(workflows.at(-1)["9"].class_type, "SaveImage");
  } finally { zReady = false; }
});
test("Gemma 4 receives attached pixels through the manual chat API", async () => {
  const result = await job({ model: "gemma4:12b", messages: [{ role: "user", content: "Describe this image", attachments: [{ type: "image/png", preview: pixel }] }] });
  assert.equal(result.status, "complete", result.error);
  assert.equal(chats.at(-1).model, "gemma4:12b");
  assert.equal(chats.at(-1).messages.at(-1).images.length, 1);
});
test("private memory endpoints reject unrelated origins and hosts", async () => {
  assert.equal((await fetch(base + "/api/memory", { headers: { Origin: "https://unrelated.example" } })).status, 403);
  const hostileHostStatus = await new Promise((resolve, reject) => {
    http.get(base + "/api/memory", { headers: { Host: "unrelated.example" } }, response => { response.resume(); resolve(response.statusCode); }).on("error", reject);
  });
  assert.equal(hostileHostStatus, 403);
  assert.equal((await fetch(base + "/api/memory", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await fetch(base + "/api/memory")).status, 200);
});

test("Z-Image checks its files before it generates an image", async () => {
  assert.equal((await (await fetch(base + "/api/z-image/status")).json()).ready, false);
  zReady = true;
  try {
    assert.equal((await (await fetch(base + "/api/z-image/status")).json()).ready, true);
    const standard = await job({ model: "z-image-turbo", messages: [{ role: "user", content: "A blue teapot" }] });
    assert.equal(standard.status, "complete", standard.error);
    assert.equal(workflows.at(-1)["2"].class_type, "CLIPLoader");
  } finally { zReady = false; }
});
