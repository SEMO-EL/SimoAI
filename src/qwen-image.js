import { randomUUID } from "node:crypto";

export const QWEN_IMAGE_FILES = [
  { file: "qwen_image_2.1_int8_convrot.safetensors", folder: "diffusion_models" },
  { file: "qwen3vl_8b_int8_convrot.safetensors", folder: "text_encoders" },
  { file: "qwen_image_2.1_vae_bf16.safetensors", folder: "vae" }
];

export function qwenImageSettings(body = {}) {
  return {
    width: dimension(body.width, 1024),
    height: dimension(body.height, 1024),
    seed: body.seed !== "" && body.seed != null && Number.isSafeInteger(Number(body.seed)) && Number(body.seed) >= 0
      ? Number(body.seed)
      : Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)
  };
}

export function buildQwenImageWorkflow(prompt, settings) {
  const { width, height, seed } = settings;
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "qwen_image_2.1_int8_convrot.safetensors", weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_8b_int8_convrot.safetensors", type: "qwen_image", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "qwen_image_2.1_vae_bf16.safetensors" } },
    "4": { class_type: "QwenImage21Cache", inputs: { model: ["1", 0], device: "auto", dtype: "default" } },
    "5": { class_type: "TextEncodeQwenImage21", inputs: { clip: ["2", 0], prompt, negative_prompt: "", resolution: Math.max(width, height), images: [] } },
    "6": { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
    "7": { class_type: "KSampler", inputs: { model: ["4", 0], seed, steps: 25, cfg: 1, sampler_name: "euler", scheduler: "simple", positive: ["5", 0], negative: ["5", 1], latent_image: ["6", 0], denoise: 1 } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: `SimoAI_QwenImage_${randomUUID()}` } }
  };
}

function dimension(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(512, Math.min(1536, Math.round(number / 32) * 32));
}
