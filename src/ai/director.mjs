// 视频导演台：AI 视频提示词导演（只依赖传入的 llm.stream，无 IO）
import { clampSeconds } from '../rules/segments.mjs'

const AUDIO_RULES = {
  full: 'Audio: write one short "Audio:" paragraph covering ambience, sound effects and any spoken lines. Spoken lines must be quoted from the story text in their original language (Mandarin Chinese), attributed to the speaker, and short enough to fit the clip duration.',
  sfx: 'Audio: write one short "Audio:" paragraph with ambience and sound effects only. No speech, no dialogue, no singing, no narration.',
  mute: 'Audio: do not describe any audio at all.',
}

export function buildDirectorSystem(config, { hostSystemAppend = '' } = {}) {
  const language = config.promptLanguage === 'zh'
    ? 'Write the visual part of each prompt in Simplified Chinese.'
    : 'Write the visual part of each prompt in English.'
  const parts = []
  if (hostSystemAppend) parts.push(`<system_append>\n${hostSystemAppend}\n</system_append>`)
  parts.push([
    'You are a film director turning an illustrated story into short video clips for the MiniMax H3 first/last-frame image-to-video model.',
    'Each clip starts exactly on keyframe A and ends exactly on keyframe B (when given). The keyframes are described by the image prompts that generated them; treat those descriptions as ground truth for characters, outfits, body positions, setting, lighting and framing.',
    'For every clip write one self-contained video prompt that:',
    '1. Opens with one sentence on the overall look (live-action, lighting, lens) consistent with the keyframes.',
    '2. Gives a "Timeline:" with 2-4 beats using time stamps such as [0s-2s], covering the whole clip duration, describing how the scene moves continuously from keyframe A to keyframe B, following the story text of that clip in order.',
    '3. Uses at most one main camera movement per clip (static, slow push-in, pan, orbit, handheld follow...) and states it explicitly. No hard cuts inside a clip unless keyframes A and B are clearly different shots.',
    '4. Keeps identity, clothing and environment consistent with both keyframes; never introduces new characters or props that are absent from the keyframes and story.',
    '5. Avoids on-screen text, subtitles, logos and watermarks.',
    AUDIO_RULES[config.audioMode] || AUDIO_RULES.full,
    language,
    'Choose each clip duration (integer seconds) within the allowed range, longer for clips whose story text contains more action or dialogue.',
    'Output ONLY a strict JSON array, no Markdown fences, one object per requested clip: [{"id": 1, "duration": 6, "prompt": "..."}]. The "prompt" value is a single string; use \\n for line breaks inside it.',
  ].join('\n'))
  if (String(config.styleNotes || '').trim()) {
    parts.push(`Additional style and continuity notes from the user (always follow):\n${String(config.styleNotes).trim()}`)
  }
  return parts.join('\n\n')
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export function buildDirectorInstruction({ segments, config, recentSummary = '' }) {
  const lines = [
    `Write video prompts for the following ${segments.length} clip(s). Allowed duration: ${config.minSeconds}-${config.maxSeconds} seconds.`,
  ]
  if (recentSummary) lines.push('', `<previous_clip>\n${clip(recentSummary, 900)}\n</previous_clip>`)
  segments.forEach((seg, i) => {
    const block = [`<clip id="${i + 1}" kind="${seg.kind}" suggested_duration="${seg.suggested || config.minSeconds}">`]
    if (seg.first) block.push(`<keyframe_A title="${clip(seg.fromTitle, 80)}">${clip(seg.fromPrompt, 2400) || '(no description)'}</keyframe_A>`)
    else block.push('<keyframe_A>none - the clip is free to open on the story moment before keyframe B</keyframe_A>')
    if (seg.last) block.push(`<keyframe_B title="${clip(seg.toTitle, 80)}">${clip(seg.toPrompt, 2400) || '(no description)'}</keyframe_B>`)
    else block.push('<keyframe_B>none - the clip continues naturally from keyframe A and settles into a closing shot</keyframe_B>')
    block.push(`<story_text>\n${String(seg.text || '').trim() || '(no story text between these keyframes; infer a natural, smooth transition)'}\n</story_text>`)
    if (seg.prompt) block.push(`<previous_draft>${clip(seg.prompt, 1500)}</previous_draft>`)
    block.push('</clip>')
    lines.push('', block.join('\n'))
  })
  lines.push('', `Return a JSON array with exactly ${segments.length} object(s), ids 1..${segments.length}.`)
  return lines.join('\n')
}

function extractJsonArray(raw) {
  let text = String(raw ?? '').trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  const body = text.slice(start, end + 1)
  try { return JSON.parse(body) } catch { /* try repair */ }
  try { return JSON.parse(body.replace(/,\s*([}\]])/g, '$1')) } catch { return null }
}

export function parseDirectorReply(raw, count, config) {
  const list = extractJsonArray(raw)
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const prompt = String(item.prompt ?? item.text ?? '').replace(/\r\n?/g, '\n').trim()
    if (prompt.length < 20) continue
    const id = Number(item.id ?? item.index ?? 0)
    out.push({
      id: Number.isInteger(id) && id >= 1 && id <= count ? id : 0,
      duration: clampSeconds(item.duration ?? item.seconds, config.minSeconds, config.maxSeconds),
      prompt: prompt.slice(0, 6000),
    })
  }
  return out
}

export async function streamText(llm, { provider, model, system, instruction, maxTokens, temperature, sessionId, signal }) {
  if (!llm || typeof llm.stream !== 'function') throw new Error('当前 DSH 没有可用的 llm 服务')
  if (!provider || !model) throw new Error('还没有可用的导演模型（provider / model）')
  const chunks = llm.stream({
    ...(sessionId ? { sessionId } : {}),
    provider,
    model,
    system,
    temperature,
    maxTokens,
    signal,
    messages: [{ role: 'user', content: [{ type: 'text', text: instruction }] }],
  })
  let text = ''
  let finishReason = ''
  let streamError = ''
  for await (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    if (chunk.type === 'finish') finishReason = String(chunk.finishReason ?? '')
    if (chunk.type === 'error') streamError = String(chunk.error?.message ?? chunk.error ?? chunk.message ?? '流式返回错误')
  }
  return { text, finishReason, streamError }
}

/**
 * 分批为片段写视频提示词。返回 Map<segmentId, {prompt, duration}>。
 */
export async function runVideoDirector(llm, { route, config, segments, hostSystemAppend = '', previousPrompt = '', onBatch, sessionPrefix = 'dsh-videodirector' }) {
  const system = buildDirectorSystem(config, { hostSystemAppend })
  const size = Math.max(1, Number(config.batchSize) || 4)
  const results = new Map()
  let recent = previousPrompt
  for (let start = 0; start < segments.length; start += size) {
    const chunk = segments.slice(start, start + size)
    const instruction = buildDirectorInstruction({ segments: chunk, config, recentSummary: recent })
    const maxTokens = Math.min(16000, 1400 * chunk.length + 600)
    let reply = null
    let parsed = []
    for (let attempt = 0; attempt < 2 && parsed.length === 0; attempt += 1) {
      reply = await streamText(llm, {
        provider: route.provider,
        model: route.model,
        system,
        instruction,
        maxTokens,
        temperature: config.temperature,
        sessionId: `${sessionPrefix}:${start}:${Date.now().toString(36)}${attempt ? '-r' : ''}`,
      })
      parsed = parseDirectorReply(reply.text, chunk.length, config)
    }
    if (!parsed.length) {
      const why = reply?.streamError || (reply?.text ? `模型返回无法解析：${String(reply.text).slice(0, 160)}` : '模型没有返回内容')
      if (results.size === 0) throw new Error(`导演模型没有写出视频提示词：${why}`)
      onBatch?.({ done: Math.min(segments.length, start + chunk.length), total: segments.length, failed: chunk.length })
      continue
    }
    const used = new Set()
    for (const item of parsed) {
      if (item.id && !used.has(item.id)) {
        used.add(item.id)
        results.set(chunk[item.id - 1].id, { prompt: item.prompt, duration: item.duration })
      }
    }
    let cursor = 0
    for (const seg of chunk) {
      if (results.has(seg.id)) continue
      while (cursor < parsed.length && parsed[cursor].id && used.has(parsed[cursor].id)) cursor += 1
      if (cursor >= parsed.length) break
      results.set(seg.id, { prompt: parsed[cursor].prompt, duration: parsed[cursor].duration })
      cursor += 1
    }
    const lastSeg = chunk[chunk.length - 1]
    recent = results.get(lastSeg.id)?.prompt || recent
    onBatch?.({ done: Math.min(segments.length, start + chunk.length), total: segments.length, failed: chunk.filter(s => !results.has(s.id)).length })
  }
  return results
}
