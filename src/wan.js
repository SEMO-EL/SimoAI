import { randomUUID } from "node:crypto";

export const WAN_PRESETS = {
  fast: { steps: 20, longEdge: 640, pixels: 640 * 384 },
  balanced: { steps: 24, longEdge: 832, pixels: 832 * 480 },
  quality: { steps: 30, longEdge: 960, pixels: 960 * 544 }
};

export const WAN_NEGATIVE = "oversaturated, overexposed, blurry details, low quality, compression artifacts, subtitles, watermark, static image, flicker, temporal inconsistency, scene cuts, distorted face, malformed hands, extra fingers, extra limbs, fused fingers, unnatural motion, cluttered background";

export function videoSettings(body = {}) {
  const preset = Object.hasOwn(WAN_PRESETS, body.quality) ? body.quality : "balanced";
  const config = WAN_PRESETS[preset];
  const frames = [49, 73, 121].includes(Number(body.frames)) ? Number(body.frames) : 49;
  let width = Number(body.width) || 832;
  let height = Number(body.height) || 480;
  if (body.aspect === "source" && Number(body.sourceWidth) > 0 && Number(body.sourceHeight) > 0) {
    width = Number(body.sourceWidth);
    height = Number(body.sourceHeight);
  }
  const ratio = Math.max(0.5, Math.min(2, width / height));
  width = ratio >= 1 ? config.longEdge : config.longEdge * ratio;
  height = ratio >= 1 ? config.longEdge / ratio : config.longEdge;
  // Bound both spatial area and total frames: square references used to nearly
  // double the work of landscape clips at the same advertised resolution.
  const areaLimit = Math.min(config.pixels, 25_600_000 / frames);
  const factor = Math.min(1, Math.sqrt(areaLimit / (width * height)));
  width = Math.max(256, Math.floor(width * factor / 32) * 32);
  height = Math.max(256, Math.floor(height * factor / 32) * 32);
  const seed = body.seed === "" || body.seed == null ? Math.floor(Math.random() * 2 ** 32) : Number(body.seed);
  if (!Number.isSafeInteger(seed) || seed < 0) throw Object.assign(new Error("Seed must be a non-negative whole number."), { statusCode: 400 });
  return { preset, width, height, frames, fps: 24, steps: config.steps, seed, negativePrompt: typeof body.negativePrompt === "string" && body.negativePrompt.trim() ? body.negativePrompt.trim().slice(0, 2000) : WAN_NEGATIVE };
}

export function buildWanWorkflow(prompt, settings, startingImage, files) {
  const { width, height, frames, steps, seed, fps, negativePrompt } = settings;
  const latentInputs = { vae: ["3", 0], width, height, length: frames, batch_size: 1 };
  const workflow = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: files.diffusion, weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: files.encoder, type: "wan", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: files.vae } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: negativePrompt, clip: ["2", 0] } },
    "6": { class_type: "Wan22ImageToVideoLatent", inputs: latentInputs },
    "7": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 8 } },
    "8": { class_type: "KSampler", inputs: { model: ["7", 0], seed, steps, cfg: 5, sampler_name: "uni_pc", scheduler: "simple", positive: ["4", 0], negative: ["5", 0], latent_image: ["6", 0], denoise: 1 } },
    "9": { class_type: "VAEDecodeTiled", inputs: { samples: ["8", 0], vae: ["3", 0], tile_size: 256, overlap: 64, temporal_size: 16, temporal_overlap: 4 } },
    "10": { class_type: "CreateVideo", inputs: { images: ["9", 0], fps } },
    "11": { class_type: "SaveVideo", inputs: { video: ["10", 0], filename_prefix: `SimoAI_Wan_${randomUUID()}`, format: "mp4", codec: "h264" } }
  };
  if (startingImage) {
    workflow["12"] = { class_type: "LoadImage", inputs: { image: startingImage } };
    latentInputs.start_image = ["12", 0];
  }
  return workflow;
}
