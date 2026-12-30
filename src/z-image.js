import { randomUUID } from "node:crypto";
export const Z_IMAGE_FILES = [
  { file: "z_image_turbo_nvfp4.safetensors", folder: "diffusion_models" },
  { file: "qwen_3_4b_fp4_mixed.safetensors", folder: "text_encoders" },
  { file: "ae.safetensors", folder: "vae" }
];
export function buildZImageWorkflow(prompt, { width, height, seed }) {
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: Z_IMAGE_FILES[0].file, weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: Z_IMAGE_FILES[1].file, type: "lumina2", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "4": { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1",0], shift: 3 } },
    "5": { class_type: "CLIPTextEncode", inputs: { clip: ["2",0], text: prompt } },
    "6": { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
    "7": { class_type: "KSampler", inputs: { model: ["4",0], positive: ["5",0], negative: ["10",0], latent_image: ["6",0], seed, steps: 8, cfg: 1, sampler_name: "res_multistep", scheduler: "simple", denoise: 1 } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["7",0], vae: ["3",0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8",0], filename_prefix: `SimoAI_ZImage_${randomUUID()}` } },
    "10": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["5",0] } }
  };
}
