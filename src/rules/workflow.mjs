// 视频导演台：MiniMax H3 首尾帧图生视频 ComfyUI API 工作流（与官方模板 video_minimax_h3_i2v 同构，纯函数）
import { H3_FPS } from './constants.mjs'

/**
 * @param {object} p
 * @param {object} p.config      normalizeConfig() 结果
 * @param {string} p.prompt      视频提示词
 * @param {number} p.width
 * @param {number} p.height
 * @param {number} p.length      帧数（已按 17k+5 取整）
 * @param {string|null} p.firstImage  ComfyUI input 目录里的首帧文件名（含子目录）
 * @param {string|null} p.lastImage   尾帧文件名
 * @param {number} p.seed
 * @param {string} p.filenamePrefix
 */
export function buildH3Workflow({ config, prompt, width, height, length, firstImage, lastImage, seed, filenamePrefix }) {
  const useLora = Boolean(config.loraEnabled && config.loraName)
  const modelRef = useLora ? ['21', 0] : ['20', 0]
  const wf = {
    20: { class_type: 'UNETLoader', inputs: { unet_name: config.unetName, weight_dtype: 'default' }, _meta: { title: 'H3 diffusion model' } },
    22: { class_type: 'CLIPLoader', inputs: { clip_name: config.clipName, type: config.clipType || 'minimax', device: 'default' }, _meta: { title: 'H3 text encoder' } },
    23: { class_type: 'VAELoader', inputs: { vae_name: config.videoVaeName }, _meta: { title: 'H3 video VAE' } },
    24: { class_type: 'VAELoader', inputs: { vae_name: config.audioVaeName }, _meta: { title: 'H3 audio VAE' } },
    40: {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: {
        clip: ['22', 0],
        vae: ['23', 0],
        prompt: String(prompt || ''),
        width: Number(width),
        height: Number(height),
        length: Number(length),
      },
      _meta: { title: 'H3 first/last frame' },
    },
    50: { class_type: 'RandomNoise', inputs: { noise_seed: Number(seed) || 0 } },
    51: { class_type: 'KSamplerSelect', inputs: { sampler_name: config.sampler || 'res_multistep' } },
    52: { class_type: 'BasicScheduler', inputs: { model: modelRef, scheduler: config.scheduler || 'simple', steps: useLora ? config.loraSteps : config.steps, denoise: 1 } },
    53: { class_type: 'BasicGuider', inputs: { model: modelRef, conditioning: ['40', 0] } },
    54: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['50', 0], guider: ['53', 0], sampler: ['51', 0], sigmas: ['52', 0], latent_image: ['40', 1] } },
    60: { class_type: 'VAEDecode', inputs: { samples: ['54', 0], vae: ['23', 0] } },
    61: { class_type: 'VAEDecodeAudio', inputs: { samples: ['54', 0], vae: ['24', 0] } },
    62: { class_type: 'CreateVideo', inputs: { images: ['60', 0], audio: ['61', 0], fps: H3_FPS } },
    63: { class_type: 'SaveVideo', inputs: { video: ['62', 0], filename_prefix: filenamePrefix || 'dsh-videodirector/segment', format: 'mp4', 'format.codec': 'h264' } },
  }
  if (useLora) {
    wf[21] = { class_type: 'LoraLoaderModelOnly', inputs: { model: ['20', 0], lora_name: config.loraName, strength_model: Number(config.loraStrength) || 1 }, _meta: { title: 'H3 turbo LoRA' } }
  }
  if (firstImage) {
    wf[30] = { class_type: 'LoadImage', inputs: { image: firstImage } }
    wf[31] = { class_type: 'ImageScale', inputs: { image: ['30', 0], upscale_method: 'lanczos', width: Number(width), height: Number(height), crop: 'center' } }
    wf[40].inputs.first_frame = ['31', 0]
  }
  if (lastImage) {
    wf[32] = { class_type: 'LoadImage', inputs: { image: lastImage } }
    wf[33] = { class_type: 'ImageScale', inputs: { image: ['32', 0], upscale_method: 'lanczos', width: Number(width), height: Number(height), crop: 'center' } }
    wf[40].inputs.last_frame = ['33', 0]
  }
  return wf
}

/** 工作流需要的模型文件，按 ComfyUI 模型目录分组（用于环境自检）。 */
export function requiredModels(config) {
  const list = [
    { folder: 'diffusion_models', name: config.unetName, label: '视频主模型' },
    { folder: 'text_encoders', name: config.clipName, label: '文本编码器' },
    { folder: 'vae', name: config.videoVaeName, label: '视频 VAE' },
    { folder: 'vae', name: config.audioVaeName, label: '音频 VAE' },
  ]
  if (config.loraEnabled && config.loraName) list.push({ folder: 'loras', name: config.loraName, label: '加速 LoRA' })
  return list
}

export const REQUIRED_NODES = Object.freeze([
  'MiniMaxH3ImageToVideo', 'UNETLoader', 'CLIPLoader', 'VAELoader', 'LoadImage', 'ImageScale', 'RandomNoise',
  'KSamplerSelect', 'BasicScheduler', 'BasicGuider', 'SamplerCustomAdvanced', 'VAEDecode', 'VAEDecodeAudio',
  'CreateVideo', 'SaveVideo', 'LoraLoaderModelOnly',
])
