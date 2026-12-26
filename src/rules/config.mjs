// 视频导演台：配置归一化（纯函数）
import { AUDIO_MODES, DEFAULT_CONFIG } from './constants.mjs'

const str = (value, fallback, max = 400) => {
  const text = typeof value === 'string' ? value.trim() : ''
  return (text || fallback).slice(0, max)
}
const num = (value, fallback, min, max) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}
const int = (value, fallback, min, max) => Math.round(num(value, fallback, min, max))
const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const d = DEFAULT_CONFIG
  let minSeconds = int(src.minSeconds, d.minSeconds, 2, 15)
  let maxSeconds = int(src.maxSeconds, d.maxSeconds, 2, 15)
  if (maxSeconds < minSeconds) [minSeconds, maxSeconds] = [maxSeconds, minSeconds]
  const roots = Array.isArray(src.imageRoots)
    ? src.imageRoots.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 12)
    : []
  return {
    comfyUrl: str(src.comfyUrl, d.comfyUrl).replace(/\/+$/, ''),
    unetName: str(src.unetName, d.unetName),
    clipName: str(src.clipName, d.clipName),
    clipType: str(src.clipType, d.clipType, 40),
    videoVaeName: str(src.videoVaeName, d.videoVaeName),
    audioVaeName: str(src.audioVaeName, d.audioVaeName),
    loraEnabled: bool(src.loraEnabled, d.loraEnabled),
    loraName: str(src.loraName, d.loraName),
    loraStrength: num(src.loraStrength, d.loraStrength, 0, 2),
    loraSteps: int(src.loraSteps, d.loraSteps, 1, 30),
    steps: int(src.steps, d.steps, 1, 80),
    sampler: str(src.sampler, d.sampler, 60),
    scheduler: str(src.scheduler, d.scheduler, 60),
    shortEdge: Math.round(int(src.shortEdge, d.shortEdge, 256, 768) / 32) * 32,
    minSeconds,
    maxSeconds,
    audioMode: AUDIO_MODES.includes(src.audioMode) ? src.audioMode : d.audioMode,
    includeTail: bool(src.includeTail, d.includeTail),
    includeHead: bool(src.includeHead, d.includeHead),
    seedMode: src.seedMode === 'fixed' ? 'fixed' : 'random',
    seed: int(src.seed, d.seed, 0, Number.MAX_SAFE_INTEGER),
    provider: typeof src.provider === 'string' ? src.provider.trim().slice(0, 120) : '',
    model: typeof src.model === 'string' ? src.model.trim().slice(0, 200) : '',
    temperature: num(src.temperature, d.temperature, 0, 2),
    batchSize: int(src.batchSize, d.batchSize, 1, 10),
    promptLanguage: src.promptLanguage === 'zh' ? 'zh' : 'en',
    inheritHostSystem: bool(src.inheritHostSystem, d.inheritHostSystem),
    styleNotes: typeof src.styleNotes === 'string' ? src.styleNotes.slice(0, 4000) : '',
    outputDir: typeof src.outputDir === 'string' ? src.outputDir.trim().slice(0, 500) : d.outputDir,
    ffmpegPath: typeof src.ffmpegPath === 'string' ? src.ffmpegPath.trim().slice(0, 500) : '',
    imageRoots: roots,
    jobTimeoutMinutes: int(src.jobTimeoutMinutes, d.jobTimeoutMinutes, 3, 240),
  }
}
