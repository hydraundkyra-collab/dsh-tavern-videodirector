// 视频导演台：全局常量与默认配置（纯数据，前后端共享）
export const PLUGIN_ID = 'dsh-tavern-videodirector'
export const PLUGIN_VERSION = '1.0.0'
export const DRAW_PLUGIN_ID = 'dsh-tavern-drawassistant'
export const STATE_PROGRESS = 'videodirector-progress'
export const STATE_FINAL = 'videodirector-final'

// MiniMax H3 原生画布：短边 768，面积上限 768×1344，宽高须为 32 的倍数；24fps，帧数取 17k+5
export const H3_MAX_AREA = 768 * 1344
export const H3_FPS = 24

export const AUDIO_MODES = Object.freeze(['full', 'sfx', 'mute'])

export const DEFAULT_CONFIG = Object.freeze({
  comfyUrl: 'http://127.0.0.1:8188',
  unetName: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  clipName: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  clipType: 'minimax',
  videoVaeName: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVaeName: 'minimax_h3_audio_vae_fp32.safetensors',
  loraEnabled: true,
  loraName: 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
  loraStrength: 1,
  loraSteps: 4,
  steps: 20,
  sampler: 'res_multistep',
  scheduler: 'simple',
  shortEdge: 768,
  minSeconds: 5,
  maxSeconds: 10,
  audioMode: 'full',
  includeTail: true,
  includeHead: false,
  seedMode: 'random', // 'random' | 'fixed'
  seed: 20261226,
  // 导演模型（留空 = 跟随酒馆后台模型）
  provider: '',
  model: '',
  temperature: 0.7,
  batchSize: 4,
  promptLanguage: 'en', // 'en' | 'zh'
  inheritHostSystem: true,
  styleNotes: '',
  // 输出与拼接（outputDir 留空 = 用户视频文件夹/DSH-VideoDirector；imageRoots 留空 = 接受配图助手给出的图片目录）
  outputDir: '',
  ffmpegPath: '',
  imageRoots: [],
  jobTimeoutMinutes: 40,
})

export const SEGMENT_STATUS = Object.freeze(['idle', 'queued', 'running', 'done', 'failed'])
