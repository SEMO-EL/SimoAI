import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { videoSettings } from "./wan.js";

const t2vTemplate = JSON.parse(await readFile(new URL("./ltx25-t2v-template.json", import.meta.url), "utf8"));
const i2vTemplate = JSON.parse(await readFile(new URL("./ltx25-i2v-template.json", import.meta.url), "utf8"));

export const LTX_FILES = [
  { file: "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", folder: "diffusion_models" },
  { file: "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", folder: "text_encoders" },
  { file: "ltx-2.5-video-vae-bf16.safetensors", folder: "vae" },
  { file: "ltx-2.5-audio-vae-bf16.safetensors", folder: "vae" },
  { file: "ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", folder: "latent_upscale_models" }
];

const OMITTED_NODES = new Set([
  "PrimitiveInt", "PrimitiveStringMultiline", "PrimitiveBoolean",
  "TextGenerateLTX2Prompt", "PreviewAny", "ComfySwitchNode"
]);
const LTX_NEGATIVE = "low quality, blurry, flicker, temporal inconsistency, watermark, subtitles";
export const LTX_REQUIRED_NODES = [...new Set([...t2vTemplate.nodes, ...i2vTemplate.nodes]
  .map((node) => node.type)
  .filter((type) => !type.startsWith("Primitive") && !OMITTED_NODES.has(type) && type !== "ResizeImageMaskNode"))]
  .concat("ImageScale", "LoadImage", "SaveVideo");

export function ltxVideoSettings(body = {}) {
  const settings = videoSettings(body);
  return {
    ...settings,
    duration: Math.max(1, Math.round((settings.frames - 1) / settings.fps)),
    negativePrompt: typeof body.negativePrompt === "string" && body.negativePrompt.trim()
      ? body.negativePrompt.trim().slice(0, 2000)
      : LTX_NEGATIVE
  };
}

export function buildLtxWorkflow(prompt, settings, startingImage, files, objectInfo) {
  const graph = startingImage ? i2vTemplate : t2vTemplate;
  const external = graph.inputs.map((input) => {
    const name = input.label || input.name;
    const values = {
      first_frame: ["900", 0],
      prompt,
      prompt_enhance: false,
      duration: settings.duration,
      width: settings.width,
      height: settings.height,
      seed: settings.seed,
      noise_seed: settings.seed,
      frame_rate: settings.fps,
      unet_name: files.diffusion,
      video_vae: files.videoVae,
      audio_vae: files.audioVae,
      clip_name: files.encoder,
      upscale_model: files.upscaler,
      prompt_enhance_model: ""
    };
    return values[name];
  });
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const links = new Map(graph.links.map((link) => [link.id, link]));
  const excludedIds = new Set(graph.nodes.filter((node) => OMITTED_NODES.has(node.type)).map((node) => node.id));
  const workflow = {};

  function setPath(target, path, value) {
    const parts = path.split(".");
    let current = target;
    for (const part of parts.slice(0, -1)) current = current[part] ||= {};
    current[parts.at(-1)] = value;
  }

  function hasPath(target, path) {
    return path.split(".").every((part) => {
      if (!target || !Object.hasOwn(target, part)) return false;
      target = target[part];
      return true;
    });
  }

  function resolveLink(id) {
    const link = links.get(id);
    if (!link) throw new Error(`LTX template link ${id} is missing.`);
    if (link.origin_id === -10) return external[link.origin_slot];
    const source = nodes.get(link.origin_id);
    if (source && OMITTED_NODES.has(source.type)) {
      const input = source.inputs?.find((candidate) => candidate.link != null);
      if (input) return resolveLink(input.link);
      return source.widgets_values?.[0];
    }
    if (source && source.type.startsWith("Primitive")) return source.widgets_values?.[0];
    if (excludedIds.has(link.origin_id)) throw new Error(`LTX template depends on omitted node ${link.origin_id}.`);
    return [String(link.origin_id), link.origin_slot];
  }

  // Flatten Comfy's official subgraph, preserving its two-pass sampler and resolving its exposed controls.
  for (const node of graph.nodes) {
    if (node.type.startsWith("Primitive") || OMITTED_NODES.has(node.type) || startingImage && node.type === "ResizeImageMaskNode") continue;
    const schema = objectInfo[node.type];
    if (!schema) throw new Error(`ComfyUI is missing the ${node.type} node required by LTX-2.5.`);
    const schemaFields = [...(schema.input_order?.required || []), ...(schema.input_order?.optional || [])];
    const socketFields = new Set((node.inputs || []).filter((input) => !input.widget).map((input) => input.name));
    const widgets = node.widgets_values || [];
    const inputs = {};
    let widgetIndex = 0;
    for (const field of schemaFields) {
      if (socketFields.has(field) || widgetIndex >= widgets.length) continue;
      setPath(inputs, field, widgets[widgetIndex++]);
    }
    for (const input of node.inputs || []) {
      if (input.link == null) continue;
      if (node.type === "CLIPTextEncode" && input.name === "text") {
        setPath(inputs, input.name, node.widgets_values?.[0] ? settings.negativePrompt : prompt);
      } else {
        setPath(inputs, input.name, resolveLink(input.link));
      }
    }
    for (const field of schema.input_order?.required || []) {
      if (!hasPath(inputs, field)) throw new Error(`LTX template is missing required ${node.type}.${field}.`);
    }
    workflow[String(node.id)] = { class_type: node.type, inputs };
  }

  if (startingImage) {
    workflow["900"] = { class_type: "LoadImage", inputs: { image: startingImage } };
    const resize = graph.nodes.find((node) => node.type === "ResizeImageMaskNode");
    workflow[String(resize.id)] = {
      class_type: "ImageScale",
      inputs: {
        image: resolveLink(resize.inputs.find((input) => input.name === "input").link),
        upscale_method: "lanczos",
        width: Math.max(64, Math.round(settings.width / 2)),
        height: Math.max(64, Math.round(settings.height / 2)),
        crop: "disabled"
      }
    };
  }

  const outputLink = graph.links.find((link) => link.target_id < 0 && link.target_id !== -10);
  if (!outputLink) throw new Error("LTX template has no video output.");
  workflow["901"] = {
    class_type: "SaveVideo",
    inputs: {
      video: [String(outputLink.origin_id), outputLink.origin_slot],
      filename_prefix: `SimoAI_LTX25_${randomUUID()}`,
      format: "mp4",
      codec: "h264"
    }
  };
  return workflow;
}

export const LTX_MODEL_FILES = {
  diffusion: LTX_FILES[0].file,
  encoder: LTX_FILES[1].file,
  videoVae: LTX_FILES[2].file,
  audioVae: LTX_FILES[3].file,
  upscaler: LTX_FILES[4].file
};
