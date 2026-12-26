// 视频导演台：分镜 → 视频片段规划（纯函数，无 IO）
import { H3_FPS, H3_MAX_AREA } from './constants.mjs'

const DEFAULT_TAGS = { startTag: 'image###', endTag: '###' }

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 正文里每个 image###…### 标记的位置（顺序 = 配图槽位顺序）。 */
export function markerSpans(text, tags = DEFAULT_TAGS) {
  const source = String(text ?? '')
  const start = tags?.startTag || DEFAULT_TAGS.startTag
  const end = tags?.endTag || DEFAULT_TAGS.endTag
  const re = new RegExp(`${escapeRegex(start)}([\\s\\S]*?)${escapeRegex(end)}`, 'g')
  const spans = []
  let match
  while ((match = re.exec(source))) {
    spans.push({ start: match.index, end: match.index + match[0].length, prompt: match[1] })
    if (match[0].length === 0) re.lastIndex += 1
  }
  return spans
}

const META_BLOCK_RE = /<(story_after_format|status|state|statusbar|thinking|think|imagethink|details|summary|update|variables?)\b[^>]*>[\s\S]*?<\/\1>/gi

/** 去掉标记、元信息块、标签与 Markdown 装饰，只留可读剧情文本。 */
export function cleanProse(text, tags = DEFAULT_TAGS, maxChars = 1800) {
  let out = String(text ?? '')
  for (const span of markerSpans(out, tags).reverse()) out = out.slice(0, span.start) + out.slice(span.end)
  out = out
    .replace(META_BLOCK_RE, ' ')
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/[*_~`]{1,3}/g, '')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
  if (out.length > maxChars) out = `${out.slice(0, maxChars)}…`
  return out
}

export function clampSeconds(value, min = 5, max = 10) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

/** 按剧情文字量给出建议时长（约每 45 个汉字 1 秒）。 */
export function suggestSeconds(text, min = 5, max = 10) {
  const chars = String(text ?? '').replace(/\s+/g, '').length
  return clampSeconds(Math.round(chars / 45) || min, min, max)
}

/** 秒数 → H3 合法帧数（24fps，向上取整到 17k+5，且至少 5 帧）。与官方模板的 Math Expression 一致。 */
export function framesForSeconds(seconds, fps = H3_FPS) {
  const base = Math.max(5, Math.round(Number(seconds) * fps))
  return base + ((((5 - (base % 17)) % 17) + 17) % 17)
}

/** 按参考图比例算 H3 输出尺寸：短边对齐 shortEdge，宽高为 32 的倍数，面积不超过 768×1344。 */
export function videoDims(imageWidth, imageHeight, shortEdge = 768, maxArea = H3_MAX_AREA) {
  const w0 = Number(imageWidth) > 0 ? Number(imageWidth) : 768
  const h0 = Number(imageHeight) > 0 ? Number(imageHeight) : 1344
  const scale = shortEdge / Math.min(w0, h0)
  let w = Math.max(32, Math.round((w0 * scale) / 32) * 32)
  let h = Math.max(32, Math.round((h0 * scale) / 32) * 32)
  if (w * h > maxArea) {
    const shrink = Math.sqrt(maxArea / (w * h))
    w = Math.max(32, Math.floor((w * shrink) / 32) * 32)
    h = Math.max(32, Math.floor((h * shrink) / 32) * 32)
  }
  return { width: w, height: h }
}

export function hashText(text) {
  let h = 0x811c9dc5
  const s = String(text ?? '')
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 片段的“成片指纹”：提示词、时长或首尾帧任何一项变了，旧视频就算过期。 */
export function segmentFingerprint(segment) {
  return hashText([
    segment?.prompt || '',
    Number(segment?.duration) || 0,
    segment?.first?.name || '',
    segment?.last?.name || '',
  ].join('|'))
}

/**
 * 根据分镜（已解析出本地图片的槽位）与正文生成片段计划：
 * - 相邻两张图组成一段首尾帧过渡（i → i+1），剧情取两个图位之间的正文；
 * - 可选尾段：最后一张图做首帧，剧情取最后一个图位之后的正文；
 * - 可选首段：第一张图做尾帧，剧情取第一个图位之前的正文。
 */
export function planSegments({ storyboard = [], rawText = '', config = {}, tags = DEFAULT_TAGS } = {}) {
  const min = Number(config.minSeconds) || 5
  const max = Number(config.maxSeconds) || 10
  const items = storyboard
    .filter(item => item && item.image && item.image.name)
    .slice()
    .sort((a, b) => a.slot - b.slot)
  const spans = markerSpans(rawText, tags)
  const source = String(rawText ?? '')
  const between = (from, to) => cleanProse(source.slice(Math.max(0, from), Math.max(from, to)), tags)
  const frame = item => (item
    ? { slot: item.slot, name: item.image.name, dir: item.image.dir, width: item.image.width || 0, height: item.image.height || 0, url: item.image.url || '' }
    : null)
  const segments = []
  const push = (kind, a, b, text) => {
    const first = frame(a)
    const last = frame(b)
    segments.push({
      id: `${kind}:${first?.name || '-'}>${last?.name || '-'}`,
      kind,
      fromSlot: a ? a.slot : -1,
      toSlot: b ? b.slot : -1,
      first,
      last,
      fromTitle: a?.title || '',
      toTitle: b?.title || '',
      fromPrompt: a?.prompt || '',
      toPrompt: b?.prompt || '',
      fromAnchor: a?.anchor || '',
      toAnchor: b?.anchor || '',
      text,
      suggested: suggestSeconds(text, min, max),
    })
  }
  if (items.length && config.includeHead) {
    const s = spans[items[0].slot]
    push('head', null, items[0], s ? between(0, s.start) : '')
  }
  for (let i = 0; i + 1 < items.length; i += 1) {
    const a = items[i]
    const b = items[i + 1]
    const sa = spans[a.slot]
    const sb = spans[b.slot]
    push('pair', a, b, sa && sb ? between(sa.end, sb.start) : '')
  }
  if (items.length && config.includeTail !== false) {
    const last = items[items.length - 1]
    const s = spans[last.slot]
    push('tail', last, null, s ? between(s.end, source.length) : '')
  }
  return segments.map((seg, index) => ({ ...seg, index }))
}

/**
 * 把新的片段计划与旧项目合并：首尾帧不变的片段保留提示词、时长、视频与状态。
 */
export function mergeSegments(planned, previous = []) {
  const byId = new Map((Array.isArray(previous) ? previous : []).map(seg => [seg.id, seg]))
  return planned.map(seg => {
    const old = byId.get(seg.id)
    if (!old) {
      return { ...seg, duration: seg.suggested, prompt: '', promptAt: 0, enabled: true, status: 'idle', progress: null, error: '', video: null }
    }
    const status = old.status === 'running' || old.status === 'queued' ? old.status : (old.video ? 'done' : (old.status === 'failed' ? 'failed' : 'idle'))
    return {
      ...seg,
      duration: Number(old.duration) || seg.suggested,
      prompt: String(old.prompt || ''),
      promptAt: Number(old.promptAt) || 0,
      enabled: old.enabled !== false,
      status,
      progress: old.progress || null,
      error: status === 'failed' ? String(old.error || '') : '',
      video: old.video || null,
      comfyPromptId: old.comfyPromptId || '',
    }
  })
}

export function isVideoStale(segment) {
  return Boolean(segment?.video && segment.video.fingerprint && segment.video.fingerprint !== segmentFingerprint(segment))
}
