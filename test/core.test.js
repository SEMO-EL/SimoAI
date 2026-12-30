import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { videoSettings, buildWanWorkflow } from "../src/wan.js";
import { buildQwenImageWorkflow, qwenImageSettings } from "../src/qwen-image.js";
import { buildLtxWorkflow, LTX_MODEL_FILES, ltxVideoSettings } from "../src/ltx.js";
import { readFileSync } from "node:fs";
import { validatePlan } from "../src/router.js";
import { toOllamaMessage } from "../src/ollama.js";
import { JobQueue } from "../src/jobs.js";
import { executePlan } from "../src/orchestrator.js";
import { validateScene } from "../src/graphics.js";

test("video presets preserve reference shape and legal latent dimensions", () => {
  const settings = videoSettings({ quality: "quality", aspect: "source", sourceWidth: 900, sourceHeight: 1600, frames: 121, seed: 0 });
  assert.ok(settings.width * settings.height * settings.frames <= 25_600_000);
  assert.ok(settings.height <= 960);
  assert.equal(settings.frames, 121);
  assert.equal(settings.seed, 0);
  assert.equal(settings.steps, 30);
  assert.equal(videoSettings({ quality: "balanced", seed: 42 }).width, 832);
  assert.equal(videoSettings({ quality: "__proto__" }).preset, "balanced");
  assert.throws(() => videoSettings({ seed: -1 }), /Seed/);
  assert.throws(() => videoSettings({ seed: 1.5 }), /Seed/);
  for (const quality of ["fast", "balanced", "quality"]) for (const frames of [49,73,121]) for (const [sourceWidth,sourceHeight] of [[1024,1024],[1280,720],[500,1500]]) {
    const s=videoSettings({quality,frames,aspect:"source",sourceWidth,sourceHeight});
    assert.ok(s.width*s.height*frames<=25_600_000); assert.equal(s.width%32,0); assert.equal(s.height%32,0);
  }
  assert.equal(videoSettings().frames,49);
});

test("image-to-video wires reference into latent, uses tiled decoding and user seed", () => {
  const workflow = buildWanWorkflow("Slow camera push-in", videoSettings({ seed: 123 }), "unique.png [input]", { diffusion: "verified.safetensors", encoder: "umt5.safetensors", vae: "wan.safetensors" });
  assert.deepEqual(workflow["6"].inputs.start_image, ["12", 0]);
  assert.equal(workflow["12"].inputs.image, "unique.png [input]");
  assert.equal(workflow["9"].class_type, "VAEDecodeTiled");
  assert.equal(workflow["8"].inputs.seed, 123);
  assert.equal(workflow["11"].inputs.codec, "h264");
  assert.doesNotMatch(workflow["11"].inputs.filename_prefix, /[\\/]/);
  assert.equal(workflow["2"].inputs.device, "default");
  assert.equal(buildWanWorkflow("Scene", videoSettings(), undefined, {})["12"], undefined);
});

test("Qwen-Image 2.1 builds a native ComfyUI workflow with bounded dimensions", () => {
  const settings = qwenImageSettings({ width: 1216, height: 832, seed: 0 });
  const workflow = buildQwenImageWorkflow("A blue paper crane", settings);
  assert.deepEqual(settings, { width: 1216, height: 832, seed: 0 });
  assert.equal(workflow["1"].inputs.unet_name, "qwen_image_2.1_int8_convrot.safetensors");
  assert.equal(workflow["2"].inputs.type, "qwen_image");
  assert.deepEqual(workflow["7"].inputs.positive, ["5", 0]);
  assert.deepEqual(workflow["7"].inputs.negative, ["5", 1]);
  assert.equal(workflow["7"].inputs.steps, 25);
  assert.equal(workflow["9"].class_type, "SaveImage");
  assert.match(workflow["9"].inputs.filename_prefix, /^SimoAI_QwenImage_/);
  assert.doesNotMatch(workflow["9"].inputs.filename_prefix, /[\\/]/);
  assert.equal(qwenImageSettings({ width: 9000, height: 480 }).width, 1536);
  assert.equal(qwenImageSettings({ width: 777, height: 777 }).width % 32, 0);
  assert.notEqual(qwenImageSettings({ seed: "" }).seed, 0);
});

test("LTX-2.5 flattens official two-pass text and image workflows for the Comfy API", () => {
  const objectInfo = JSON.parse(readFileSync(new URL("./fixtures/ltx-node-schemas.json", import.meta.url), "utf8"));
  const settings = ltxVideoSettings({ quality: "fast", frames: 49, seed: 17 });
  assert.equal(settings.duration, 2);
  const textWorkflow = buildLtxWorkflow("A red boat crossing a lake", settings, undefined, LTX_MODEL_FILES, objectInfo);
  assert.equal(textWorkflow["384"].class_type, "UNETLoader");
  assert.equal(textWorkflow["364"].inputs.text, "A red boat crossing a lake");
  assert.equal(textWorkflow["339"].inputs.noise_seed, 17);
  assert.equal(textWorkflow["344"].class_type, "SamplerCustomAdvanced");
  assert.equal(textWorkflow["368"].class_type, "SamplerCustomAdvanced");
  assert.equal(textWorkflow["348"].class_type, "LTXVLatentUpsampler");
  assert.deepEqual(textWorkflow["901"].inputs.video, ["370", 0]);
  assert.doesNotMatch(textWorkflow["901"].inputs.filename_prefix, /[\\/]/);

  const imageWorkflow = buildLtxWorkflow("A red boat crossing a lake", settings, "reference.png [input]", LTX_MODEL_FILES, objectInfo);
  assert.equal(imageWorkflow["900"].class_type, "LoadImage");
  assert.equal(imageWorkflow["351"].class_type, "ImageScale");
  assert.equal(imageWorkflow["351"].inputs.image[0], "900");
  assert.equal(imageWorkflow["357"].class_type, "LTXVImgToVideoInplace");
  assert.equal(imageWorkflow["349"].class_type, "LTXVImgToVideoInplace");
});

test("router validates all tasks and rejects invented tools or forward references", () => {
  const plan = { reason: "Write code", tasks: [{id:"answer",tool:"coding",prompt:"Write code",reference:"none"}] };
  assert.deepEqual(validatePlan(plan), plan);
  assert.throws(() => validatePlan({...plan,tasks:[{...plan.tasks[0],tool:"execute_shell"}]}),/invalid/);
  assert.throws(() => validatePlan({...plan,tasks:[{...plan.tasks[0],reference:"future"}]}),/unavailable/);
  assert.throws(() => validatePlan({...plan,tasks:[plan.tasks[0],plan.tasks[0]]}),/invalid/);
  assert.throws(() => validateScene({background:"url(file://bad)",elements:[]}),/invalid/);
  const geometry = validatePlan({ reason: "Animate geometry", tasks: [
    { id: "diagram", tool: "diagram", prompt: "A circle", reference: "none" },
    { id: "clip", tool: "video", prompt: "Grow a dot into that circle", reference: "diagram" }
  ] });
  assert.equal(geometry.tasks[1].tool, "animation");
});

test("multi-output plan publishes an answer before media and keeps it after a failure", async () => {
  const signal=new AbortController().signal, snapshots=[];
  const plan={reason:"Explain then illustrate",tasks:[{id:"answer",tool:"chat",reference:"none"},{id:"image",tool:"image",reference:"none"},{id:"clip",tool:"video",reference:"image"},{id:"diagram",tool:"diagram",reference:"none"}]};
  const executed=[];
  const result=await executePlan(plan,async(task)=>{executed.push(task.id);if(task.id==="image")throw Error("Image failed");return {message:{content:"Useful answer"}}},{signal,report:(stage,detail)=>snapshots.push(structuredClone(detail))});
  assert.deepEqual(executed,["answer","image","diagram"]);
  assert.equal(result.outputs[0].result.message.content,"Useful answer");
  assert.equal(result.outputs[2].status,"error");
  assert.equal(result.outputs[3].status,"complete");
  assert.ok(snapshots.some(s=>s.outputs.length===1&&s.outputs[0].status==="complete"));
});

test("cancelling a plan prevents later tools and preserves published results", async () => {
  const controller=new AbortController();let latest;
  await assert.rejects(executePlan({reason:"test",tasks:[{id:"a",tool:"chat",reference:"none"},{id:"b",tool:"video",reference:"none"}]},async()=>({message:{content:"Answer"}}),{signal:controller.signal,report:(stage,detail)=>{latest=detail;if(detail.outputs.length)controller.abort()}}));
  assert.equal(latest.outputs[0].result.message.content,"Answer");
  assert.equal(latest.taskPlan[1].status,"pending");
});

test("vision receives scanned PDF pages; text models receive no image payload", () => {
  const message = { role: "user", content: "Read this", attachments: [{ pages: ["data:image/jpeg;base64,YWJj"] }] };
  assert.deepEqual(toOllamaMessage(message, "gemma3:12b").images, ["YWJj"]);
  assert.equal(toOllamaMessage(message, "qwen3:14b").images, undefined);
  assert.equal(toOllamaMessage({ role: "assistant", content: "", image: "/api/generated-image" }, "qwen3:14b").content, "[Generated image]");
});

test("GPU queue serializes jobs and recovers after cancellation and errors", async () => {
  let concurrent = 0; let maximum = 0; const executed = [];
  const queue = new JobQueue(async (body, { signal, report }) => {
    concurrent++; maximum = Math.max(maximum, concurrent); executed.push(body.id); report("Working");
    try { await delay(20, undefined, { signal }); if (body.fail) throw new Error("Expected failure"); return body.id; }
    finally { concurrent--; }
  });
  const first = queue.create({ id: 1 });
  const skipped = queue.create({ id: 2 }); queue.cancel(skipped.id);
  const failed = queue.create({ id: 3, fail: true });
  const last = queue.create({ id: 4 });
  await queue.tail;
  assert.equal(maximum, 1);
  assert.deepEqual(executed, [1, 3, 4]);
  assert.equal(queue.view(first.id).status, "complete");
  assert.equal(queue.view(skipped.id).status, "cancelled");
  assert.equal(queue.view(failed.id).status, "error");
  assert.equal(queue.view(last.id).result, 4);
  const cancelled = queue.create({ id: 5 });
  await delay(5); queue.cancel(cancelled.id); await queue.tail;
  assert.equal(queue.view(cancelled.id).status, "cancelled");
});

test("image routing preserves explicit model choices per task and drops invented choices", () => {
  const make = model => ({ reason: "Images", tasks: [{ id: "still", tool: "image", prompt: "A lighthouse", reference: "none", imageOptions: { model } }] });
  assert.deepEqual(validatePlan(make("z-image-turbo"), "Generate a lighthouse with Z-Image Turbo").tasks[0].imageOptions, { model: "z-image-turbo" });
  assert.equal(validatePlan(make("z-image-turbo"), "Generate a lighthouse").tasks[0].imageOptions, undefined);
  assert.throws(() => validatePlan(make("invented"), "Generate a lighthouse"), /invalid image/);
  const plan = { reason: "Two images", tasks: [make("z-image-turbo").tasks[0], { ...make("qwen-image-2.1").tasks[0], id: "other" }] };
  assert.deepEqual(validatePlan(plan, "Use Z-Image for the first and Qwen-Image for the second").tasks.map(task => task.imageOptions.model), ["z-image-turbo", "qwen-image-2.1"]);
});
