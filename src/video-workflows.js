import { randomUUID } from "node:crypto";
import { videoSettings } from "./wan.js";

export function specialistVideoSettings(model, body = {}) {
  const settings = videoSettings(body);
  if (model === "ltx-2.3") {
    const alignment = settings.preset === "quality" ? 64 : 32;
    settings.width = Math.max(256, Math.floor(settings.width / alignment) * alignment);
    settings.height = Math.max(256, Math.floor(settings.height / alignment) * alignment);
    settings.steps = 8;
    settings.refineSteps = settings.preset === "quality" ? 3 : 0;
  } else settings.steps = model === "wan2.2-i2v-14b" ? 4 : 16;
  return settings;
}

const node = (class_type, inputs) => ({ class_type, inputs });
function videoOutput(workflow, images, fps, prefix, audio) {
  workflow["90"] = node("CreateVideo", { images, fps, ...(audio ? { audio } : {}) });
  workflow["91"] = node("SaveVideo", { video: ["90", 0], filename_prefix: `SimoAI_${prefix}_${randomUUID()}`, format: "mp4", codec: "h264" });
  return workflow;
}
const decode = (samples, vae) => node("VAEDecodeTiled", { samples, vae, tile_size: 256, overlap: 64, temporal_size: 16, temporal_overlap: 4 });

export function buildLtx23Workflow(prompt, s, startingImage, files) {
  const refine = s.refineSteps > 0;
  const width = refine ? s.width / 2 : s.width;
  const height = refine ? s.height / 2 : s.height;
  const w = {
    "1": node("UnetLoaderGGUF", { unet_name: files.diffusion }),
    "2": node("DualCLIPLoader", { clip_name1: files.encoder, clip_name2: files.connectors, type: "ltxv", device: "default" }),
    "3": node("VAELoader", { vae_name: files.videoVae }),
    "4": node("VAELoader", { vae_name: files.audioVae }),
    "5": node("CLIPTextEncode", { text: prompt, clip: ["2", 0] }),
    "6": node("CLIPTextEncode", { text: s.negativePrompt, clip: ["2", 0] }),
    "7": node("LTXVConditioning", { positive: ["5", 0], negative: ["6", 0], frame_rate: s.fps }),
    "8": node("EmptyLTXVLatentVideo", { width, height, length: s.frames, batch_size: 1 }),
    "9": node("LTXVEmptyLatentAudio", { frames_number: s.frames, frame_rate: s.fps, batch_size: 1, audio_vae: ["4", 0] }),
    "10": node("LTXVConcatAVLatent", { video_latent: ["8", 0], audio_latent: ["9", 0] }),
    "11": node("RandomNoise", { noise_seed: s.seed }),
    "12": node("CFGGuider", { model: ["1", 0], positive: ["7", 0], negative: ["7", 1], cfg: 1 }),
    "13": node("KSamplerSelect", { sampler_name: "euler" }),
    "14": node("ManualSigmas", { sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0" }),
    "15": node("SamplerCustomAdvanced", { noise: ["11", 0], guider: ["12", 0], sampler: ["13", 0], sigmas: ["14", 0], latent_image: ["10", 0] }),
    "16": node("LTXVSeparateAVLatent", { av_latent: ["15", 0] })
  };
  if (startingImage) {
    w["20"] = node("LoadImage", { image: startingImage });
    w["8"] = node("LTXVImgToVideo", { positive: ["7", 0], negative: ["7", 1], vae: ["3", 0], image: ["20", 0], width, height, length: s.frames, batch_size: 1, strength: 1 });
    w["10"].inputs.video_latent = ["8", 2];
    w["12"].inputs.positive = ["8", 0];
    w["12"].inputs.negative = ["8", 1];
  }
  let videoLatent = ["16", 0];
  let audioLatent = ["16", 1];
  if (refine) {
    w["30"] = node("LatentUpscaleModelLoader", { model_name: files.upscaler });
    w["31"] = node("LTXVLatentUpsampler", { samples: videoLatent, upscale_model: ["30", 0], vae: ["3", 0] });
    let upscaled = ["31", 0];
    if (startingImage) {
      w["32"] = node("LTXVImgToVideoInplace", { vae: ["3", 0], image: ["20", 0], latent: upscaled, strength: 1, bypass: false });
      upscaled = ["32", 0];
    }
    w["33"] = node("LTXVConcatAVLatent", { video_latent: upscaled, audio_latent: audioLatent });
    w["34"] = node("ManualSigmas", { sigmas: "0.85, 0.725, 0.421875, 0.0" });
    w["35"] = node("SamplerCustomAdvanced", { noise: ["11", 0], guider: ["12", 0], sampler: ["13", 0], sigmas: ["34", 0], latent_image: ["33", 0] });
    w["36"] = node("LTXVSeparateAVLatent", { av_latent: ["35", 0] });
    videoLatent = ["36", 0]; audioLatent = ["36", 1];
  }
  w["80"] = decode(videoLatent, ["3", 0]);
  w["81"] = node("LTXVAudioVAEDecode", { samples: audioLatent, audio_vae: ["4", 0] });
  return videoOutput(w, ["80", 0], s.fps, "LTX23", ["81", 0]);
}

export function buildWan14Workflow(prompt, s, startingImage, files) {
  if (!startingImage) throw Object.assign(new Error("Wan 14B LightX2V requires a reference image. Attach an image or use LTX-2.3 for text-to-video."), { statusCode: 400 });
  const common = { noise_seed: s.seed, steps: 4, cfg: 1, sampler_name: "euler", scheduler: "simple", positive: ["6", 0], negative: ["6", 1] };
  const w = {
    "1": node("UNETLoader", { unet_name: files.high, weight_dtype: "default" }),
    "2": node("CLIPLoader", { clip_name: files.encoder, type: "wan", device: "default" }),
    "3": node("VAELoader", { vae_name: files.vae }),
    "4": node("CLIPTextEncode", { text: prompt, clip: ["2", 0] }),
    "5": node("CLIPTextEncode", { text: s.negativePrompt, clip: ["2", 0] }),
    "6": node("WanImageToVideo", { positive: ["4", 0], negative: ["5", 0], vae: ["3", 0], width: s.width, height: s.height, length: s.frames, batch_size: 1, start_image: ["20", 0] }),
    "7": node("ModelSamplingSD3", { model: ["21", 0], shift: 5 }),
    "8": node("KSamplerAdvanced", { ...common, model: ["7", 0], add_noise: "enable", latent_image: ["6", 2], start_at_step: 0, end_at_step: 2, return_with_leftover_noise: "enable" }),
    "9": node("UNETLoader", { unet_name: files.low, weight_dtype: "default" }),
    "10": node("ModelSamplingSD3", { model: ["22", 0], shift: 5 }),
    "11": node("KSamplerAdvanced", { ...common, model: ["10", 0], add_noise: "disable", latent_image: ["8", 0], start_at_step: 2, end_at_step: 4, return_with_leftover_noise: "disable" }),
    "20": node("LoadImage", { image: startingImage }),
    "21": node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: files.highCorrection, strength_model: 1 }),
    "22": node("LoraLoaderModelOnly", { model: ["9", 0], lora_name: files.lowCorrection, strength_model: 1 }),
    "80": decode(["11", 0], ["3", 0])
  };
  return videoOutput(w, ["80", 0], s.fps, "Wan14B");
}

export function buildKandinskyWorkflow(prompt, s, files) {
  const w = {
    "1": node("UNETLoader", { unet_name: files.diffusion, weight_dtype: "default" }),
    "2": node("DualCLIPLoader", { clip_name1: files.encoder, clip_name2: files.clip, type: "kandinsky5", device: "default" }),
    "3": node("VAELoader", { vae_name: files.vae }),
    "4": node("CLIPTextEncode", { text: prompt, clip: ["2", 0] }),
    "5": node("CLIPTextEncode", { text: s.negativePrompt, clip: ["2", 0] }),
    "6": node("EmptyHunyuanLatentVideo", { width: s.width, height: s.height, length: s.frames, batch_size: 1 }),
    "7": node("ModelSamplingSD3", { model: ["1", 0], shift: 5 }),
    "8": node("KSampler", { model: ["7", 0], seed: s.seed, steps: 16, cfg: 1, sampler_name: "euler", scheduler: "simple", positive: ["4", 0], negative: ["5", 0], latent_image: ["6", 0], denoise: 1 }),
    "80": decode(["8", 0], ["3", 0])
  };
  return videoOutput(w, ["80", 0], s.fps, "Kandinsky5");
}
