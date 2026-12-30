export const VIDEO_MODELS = {
  "ltx-2.3": {
    name: "LTX-2.3 Distilled 1.1", imageToVideo: true,
    files: [
      { key: "diffusion", folder: "diffusion_models", repo: "unsloth/LTX-2.3-GGUF", path: "distilled-1.1/ltx-2.3-22b-distilled-1.1-Q4_K_S.gguf" },
      { key: "encoder", folder: "text_encoders", repo: "Comfy-Org/ltx-2", path: "split_files/text_encoders/gemma_3_12B_it_fp4_mixed.safetensors" },
      { key: "connectors", folder: "text_encoders", repo: "unsloth/LTX-2.3-GGUF", path: "text_encoders/ltx-2.3-22b-distilled_embeddings_connectors.safetensors" },
      { key: "videoVae", folder: "vae", repo: "unsloth/LTX-2.3-GGUF", path: "vae/ltx-2.3-22b-distilled_video_vae.safetensors" },
      { key: "audioVae", folder: "vae", repo: "unsloth/LTX-2.3-GGUF", path: "vae/ltx-2.3-22b-distilled_audio_vae.safetensors" },
      { key: "upscaler", folder: "latent_upscale_models", repo: "Lightricks/LTX-2.3", path: "ltx-2.3-spatial-upscaler-x2-1.1.safetensors" }
    ],
    nodes: ["UnetLoaderGGUF", "DualCLIPLoader", "VAELoader", "CLIPTextEncode", "LTXVConditioning", "EmptyLTXVLatentVideo", "LTXVImgToVideo", "LTXVEmptyLatentAudio", "LTXVConcatAVLatent", "LTXVSeparateAVLatent", "LTXVAudioVAEDecode", "KSamplerSelect", "ManualSigmas", "RandomNoise", "CFGGuider", "SamplerCustomAdvanced", "VAEDecodeTiled", "CreateVideo", "SaveVideo", "LoadImage"]
  },
  "wan2.2-i2v-14b": {
    name: "Wan 2.2 14B LightX2V", imageToVideo: true, requiresImage: true,
    files: [
      { key: "high", folder: "diffusion_models", repo: "InsecureErasure/Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-NVFP4", path: "Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-high-nvfp4.safetensors" },
      { key: "low", folder: "diffusion_models", repo: "InsecureErasure/Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-NVFP4", path: "Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-low-nvfp4.safetensors" },
      { key: "highCorrection", folder: "loras", repo: "InsecureErasure/Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-NVFP4", path: "Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-high-nvfp4-r64-lora.safetensors" },
      { key: "lowCorrection", folder: "loras", repo: "InsecureErasure/Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-NVFP4", path: "Wan2.2-I2V-A14B-Moe-Distill-Lightx2v-low-nvfp4-r64-lora.safetensors" },
      { key: "encoder", folder: "text_encoders", existing: ["umt5_xxl_fp8_e4m3fn_scaled_simoai.safetensors", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"], repo: "Comfy-Org/Wan_2.1_ComfyUI_repackaged", path: "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors" },
      { key: "vae", folder: "vae", repo: "Comfy-Org/Wan_2.2_ComfyUI_Repackaged", path: "split_files/vae/wan_2.1_vae.safetensors" }
    ],
    nodes: ["UNETLoader", "LoraLoaderModelOnly", "CLIPLoader", "VAELoader", "CLIPTextEncode", "WanImageToVideo", "ModelSamplingSD3", "KSamplerAdvanced", "VAEDecodeTiled", "CreateVideo", "SaveVideo", "LoadImage"]
  },
  "kandinsky-5-lite": {
    name: "Kandinsky 5 Lite 16-step", imageToVideo: false,
    files: [
      { key: "diffusion", folder: "diffusion_models", repo: "kandinskylab/Kandinsky-5.0-T2V-Lite-distilled16steps-5s", path: "model/kandinsky5lite_t2v_distilled16steps_5s.safetensors" },
      { key: "encoder", folder: "text_encoders", repo: "Comfy-Org/Hunyuan-Video-1.5", path: "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors" },
      { key: "clip", folder: "text_encoders", repo: "comfyanonymous/flux_text_encoders", path: "clip_l.safetensors" },
      { key: "vae", folder: "vae", repo: "Kijai/HunyuanVideo_comfy", path: "hunyuan_video_vae_bf16.safetensors" }
    ],
    nodes: ["UNETLoader", "DualCLIPLoader", "VAELoader", "CLIPTextEncode", "EmptyHunyuanLatentVideo", "ModelSamplingSD3", "KSampler", "VAEDecodeTiled", "CreateVideo", "SaveVideo"]
  }
};

export const modelFilename = (entry) => entry.path.split("/").at(-1);
