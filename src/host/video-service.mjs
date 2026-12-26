// 视频导演台宿主：项目（每层一个）、AI 写视频提示词、ComfyUI 串行生成队列、ffmpeg 拼接
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { runVideoDirector } from '../ai/director.mjs'
import { normalizeConfig } from '../rules/config.mjs'
import { PLUGIN_ID, STATE_FINAL, STATE_PROGRESS } from '../rules/constants.mjs'
import { framesForSeconds, hashText, isVideoStale, mergeSegments, planSegments, segmentFingerprint, videoDims } from '../rules/segments.mjs'
import { buildH3Workflow, REQUIRED_NODES, requiredModels } from '../rules/workflow.mjs'
import { fileExists, fromRelative, loadImageInfo, projectDir, resolveImageRef, resolveOutputDir, toRelative } from './media.mjs'
import { projectKey } from './store.mjs'

export function createVideoService({ ctx, doc, deps, persistence, comfy, ffmpeg, dataRoot, logger }) {
  const log = msg => logger?.info?.(`videodirector: ${msg}`)
  const warn = msg => logger?.warn?.(`videodirector: ${msg}`)
  const config = () => doc.config
  const outDir = () => resolveOutputDir(doc.config)
  const clientId = `dsh-videodirector-${randomUUID().slice(0, 8)}`
  const queue = []
  let running = null
  let pumping = false
  const promptJobs = new Map()
  const concatJobs = new Map()
  const uploaded = new Map()
  const publishTimers = new Map()

  // ---------- 工具 ----------
  const getProject = (gameId, turn) => doc.projects[projectKey(gameId, turn)] || null
  const videoUrl = rel => (rel ? `/${PLUGIN_ID}/${doc.routeBase}/video?f=${encodeURIComponent(rel)}` : '')

  function publish(project, kind = 'progress', immediate = false) {
    if (!project) return
    const key = projectKey(project.gameId, project.turn)
    const fire = () => {
      publishTimers.delete(key)
      const name = kind === 'final' ? STATE_FINAL : STATE_PROGRESS
      Promise.resolve(ctx.tavern.publishState?.({ gameId: project.gameId, name, data: { turn: project.turn, kind, at: Date.now() } }))
        .catch(() => {})
    }
    if (immediate || kind === 'final') { clearTimeout(publishTimers.get(key)); fire(); return }
    if (publishTimers.has(key)) return
    const timer = setTimeout(fire, 800)
    timer.unref?.()
    publishTimers.set(key, timer)
  }

  function finalFingerprint(project) {
    const segs = project.segments.filter(s => s.enabled !== false && s.video)
    return hashText(segs.map(s => `${s.id}:${s.video.file}`).join('|'))
  }

  function projectView(project) {
    if (!project) return null
    const key = projectKey(project.gameId, project.turn)
    const queuedIds = queue.filter(item => item.key === key).map(item => item.segmentId)
    const segments = project.segments.map(seg => ({
      ...seg,
      videoUrl: seg.video ? `${videoUrl(seg.video.file)}&v=${seg.video.at}` : '',
      stale: isVideoStale(seg),
      queuePosition: seg.status === 'queued' ? queuedIds.indexOf(seg.id) + 1 : 0,
    }))
    const enabled = segments.filter(s => s.enabled !== false)
    const final = project.final && project.final.file
      ? { ...project.final, url: `${videoUrl(project.final.file)}&v=${project.final.at}`, stale: project.final.fingerprint !== finalFingerprint(project) }
      : null
    return {
      gameId: project.gameId,
      turn: project.turn,
      textVersion: project.textVersion,
      versionChanged: Boolean(project.versionChanged),
      updatedAt: project.updatedAt,
      segments,
      final,
      promptJob: promptJobs.get(key) || null,
      concatJob: concatJobs.get(key) || null,
      running: running && running.key === key ? { segmentId: running.segmentId } : null,
      totals: {
        segments: enabled.length,
        prompted: enabled.filter(s => s.prompt).length,
        done: enabled.filter(s => s.video && !isVideoStale(s)).length,
        seconds: enabled.reduce((sum, s) => sum + (Number(s.duration) || 0), 0),
      },
    }
  }

  async function resolveRoute(gameId) {
    const c = config()
    if (c.provider && c.model) return { provider: c.provider, model: c.model, source: 'config' }
    const pick = value => {
      if (!value) return null
      const provider = String(value.provider ?? value.providerId ?? '').trim()
      const model = String(value.model ?? value.modelId ?? '').trim()
      return provider && model ? { provider, model } : null
    }
    let route = null
    try { route = pick((await ctx.tavern.taskModels?.({ gameId }))?.background) } catch { /* ignore */ }
    if (!route && typeof ctx.tavern.foregroundModel === 'function') {
      try { route = pick(await ctx.tavern.foregroundModel({ gameId })) } catch { /* ignore */ }
    }
    if (!route) throw new Error('没有可用的导演模型：请在设置里填写 provider / model，或在酒馆里设置后台模型')
    return { ...route, source: 'fallback' }
  }

  async function readHostSystemAppend() {
    if (!config().inheritHostSystem || !dataRoot) return ''
    try {
      const raw = JSON.parse((await readFile(join(dataRoot, 'tavern-settings.json'), 'utf8')).replace(/^\uFEFF/, ''))
      const value = raw?.promptOverrides?.['system-append']
      const text = typeof value === 'string' ? value : (value?.text ?? value?.content ?? '')
      return String(text || '').trim()
    } catch {
      return ''
    }
  }

  // ---------- 项目载入 ----------
  async function loadProject({ gameId, chatId = '', turn, storyboard = [] }) {
    if (!gameId) throw new Error('缺少 gameId')
    const turnNo = Number(turn)
    if (!(turnNo > 0)) throw new Error('缺少楼层号')
    const info = await ctx.tavern.getTurn({ gameId, turn: turnNo })
    if (!info) throw new Error(`第 ${turnNo} 轮不存在或尚未结算`)
    const rawText = String(info.rawText || info.text || '')
    const roots = config().imageRoots
    const items = []
    const missing = []
    for (const item of Array.isArray(storyboard) ? storyboard : []) {
      const slot = Number(item?.slot)
      if (!Number.isInteger(slot) || slot < 0) continue
      const ref = resolveImageRef(item.imageUrl, roots)
      if (!ref || !fileExists(ref.path)) { missing.push(slot); continue }
      let width = 0
      let height = 0
      try { ({ width, height } = await loadImageInfo(ref.path)) } catch { /* ignore */ }
      items.push({
        slot,
        title: String(item.title || '').slice(0, 200),
        prompt: String(item.prompt || '').slice(0, 6000),
        anchor: String(item.anchor || '').slice(0, 200),
        image: { ...ref, width, height, url: String(item.imageUrl || '') },
      })
    }
    const key = projectKey(gameId, turnNo)
    const previous = doc.projects[key]
    const planned = planSegments({ storyboard: items, rawText, config: config() })
    const segments = mergeSegments(planned, previous?.segments || [])
    const project = {
      gameId,
      chatId: chatId || previous?.chatId || '',
      turn: turnNo,
      textVersion: info.textVersion,
      versionChanged: false,
      createdAt: previous?.createdAt || Date.now(),
      updatedAt: Date.now(),
      segments,
      final: previous?.final || null,
      missingSlots: missing,
    }
    doc.projects[key] = project
    persistence.save()
    return { project: projectView(project), missingSlots: missing, imageCount: items.length }
  }

  function updateSegment({ gameId, turn, segmentId, patch = {} }) {
    const project = getProject(gameId, turn)
    if (!project) throw new Error('请先载入这一层')
    const seg = project.segments.find(s => s.id === segmentId)
    if (!seg) throw new Error('找不到这个片段')
    if (seg.status === 'running') throw new Error('这一段正在生成，先停止再修改')
    if (typeof patch.prompt === 'string') { seg.prompt = patch.prompt.slice(0, 6000); seg.promptAt = Date.now() }
    if (patch.duration !== undefined) {
      const c = config()
      seg.duration = Math.min(15, Math.max(2, Math.round(Number(patch.duration) || c.minSeconds)))
    }
    if (typeof patch.enabled === 'boolean') seg.enabled = patch.enabled
    project.updatedAt = Date.now()
    persistence.save()
    publish(project)
    return projectView(project)
  }

  async function clearVideo({ gameId, turn, segmentId }) {
    const project = getProject(gameId, turn)
    const seg = project?.segments.find(s => s.id === segmentId)
    if (!seg) throw new Error('找不到这个片段')
    if (seg.status === 'running' || seg.status === 'queued') throw new Error('先停止生成再删除')
    const full = seg.video ? fromRelative(outDir(), seg.video.file) : null
    seg.video = null
    seg.status = 'idle'
    seg.error = ''
    if (full) await rm(full, { force: true }).catch(() => {})
    persistence.save()
    publish(project, 'final')
    return projectView(project)
  }

  // ---------- AI 写视频提示词（后台任务） ----------
  function startPromptJob({ gameId, turn, segmentIds = null, onlyEmpty = false }) {
    const project = getProject(gameId, turn)
    if (!project) throw new Error('请先载入这一层')
    const key = projectKey(gameId, turn)
    if (promptJobs.get(key)?.running) throw new Error('这一层正在写提示词')
    const wanted = Array.isArray(segmentIds) && segmentIds.length ? new Set(segmentIds) : null
    const targets = project.segments.filter(s => (wanted ? wanted.has(s.id) : s.enabled !== false) && (!onlyEmpty || !s.prompt) && s.status !== 'running')
    if (!targets.length) throw new Error(onlyEmpty ? '所有片段都已经有提示词了' : '没有可写提示词的片段')
    if (!deps.llm?.stream) throw new Error('当前 DSH 没有可用的 llm 服务')
    const job = { running: true, done: 0, total: targets.length, error: '', startedAt: Date.now() }
    promptJobs.set(key, job)
    publish(project, 'progress', true)
    void (async () => {
      try {
        const route = await resolveRoute(gameId)
        const hostSystemAppend = await readHostSystemAppend()
        const firstIndex = targets[0].index
        const previousPrompt = project.segments.find(s => s.index === firstIndex - 1)?.prompt || ''
        const results = await runVideoDirector(deps.llm, {
          route,
          config: config(),
          segments: targets,
          hostSystemAppend,
          previousPrompt,
          sessionPrefix: `dsh-videodirector:${gameId}:${turn}`,
          onBatch: ({ done }) => { job.done = done; publish(project) },
        })
        const now = Date.now()
        let updated = 0
        for (const seg of project.segments) {
          const hit = results.get(seg.id)
          if (!hit) continue
          seg.prompt = hit.prompt
          seg.duration = hit.duration
          seg.promptAt = now
          updated += 1
        }
        job.done = targets.length
        job.updated = updated
        if (updated < targets.length) job.error = `有 ${targets.length - updated} 段没有写出来，可以单独重写`
        project.updatedAt = now
        persistence.save()
        log(`第 ${turn} 轮写好 ${updated}/${targets.length} 段视频提示词（${route.provider}/${route.model}）`)
      } catch (error) {
        job.error = String(error?.message ?? error)
        warn(`第 ${turn} 轮写提示词失败：${job.error}`)
      } finally {
        job.running = false
        job.finishedAt = Date.now()
        publish(project, 'progress', true)
      }
    })()
    return projectView(project)
  }

  // ---------- ComfyUI 串行生成队列 ----------
  function enqueue({ gameId, turn, segmentIds = null, force = false }) {
    const project = getProject(gameId, turn)
    if (!project) throw new Error('请先载入这一层')
    const key = projectKey(gameId, turn)
    const wanted = Array.isArray(segmentIds) && segmentIds.length ? new Set(segmentIds) : null
    let added = 0
    const noPrompt = []
    for (const seg of project.segments) {
      if (wanted ? !wanted.has(seg.id) : seg.enabled === false) continue
      if (seg.status === 'queued' || seg.status === 'running') continue
      if (!wanted && !force && seg.video && !isVideoStale(seg)) continue
      if (!String(seg.prompt || '').trim()) { noPrompt.push(seg.index + 1); continue }
      seg.status = 'queued'
      seg.error = ''
      seg.progress = null
      queue.push({ key, segmentId: seg.id })
      added += 1
    }
    if (!added && noPrompt.length) throw new Error(`第 ${noPrompt.join('、')} 段还没有视频提示词，请先写提示词`)
    if (!added) throw new Error('没有需要生成的片段（已完成的片段不会重复生成，可在单段上点「重新生成」）')
    persistence.save()
    publish(project, 'progress', true)
    void pump()
    return { project: projectView(project), added, skippedNoPrompt: noPrompt }
  }

  function stop({ gameId, turn = 0 }) {
    const matches = item => item.key.startsWith(`${gameId}|`) && (!turn || item.key === projectKey(gameId, turn))
    const touched = new Set()
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const item = queue[i]
      if (!matches(item)) continue
      queue.splice(i, 1)
      const project = doc.projects[item.key]
      const seg = project?.segments.find(s => s.id === item.segmentId)
      if (seg && seg.status === 'queued') { seg.status = seg.video ? 'done' : 'idle'; seg.progress = null }
      if (project) touched.add(project)
    }
    if (running && matches(running)) {
      running.abort.abort(new Error('已停止'))
      if (running.promptId) void comfy.cancel(running.promptId)
      const project = doc.projects[running.key]
      if (project) touched.add(project)
    }
    persistence.save()
    for (const project of touched) publish(project, 'progress', true)
    return { stopped: true }
  }

  async function uploadFrame(frame) {
    const key = `${frame.dir}|${frame.name}`
    const cached = uploaded.get(key)
    if (cached && cached.base === comfy.base()) return cached.name
    const info = await loadImageInfo(join(frame.dir, frame.name))
    const name = `vd_${hashText(key)}_${basename(frame.name).replace(/[^A-Za-z0-9_.-]+/g, '_')}`
    const stored = await comfy.uploadImage(info.buf, name, 'dsh-videodirector', info.mime || 'image/png')
    uploaded.set(key, { base: comfy.base(), name: stored })
    return stored
  }

  async function runSegment(project, seg, abort) {
    const c = normalizeConfig(config())
    const anchorFrame = seg.first || seg.last
    const dims = videoDims(anchorFrame?.width, anchorFrame?.height, c.shortEdge)
    const length = framesForSeconds(seg.duration || c.minSeconds)
    seg.progress = { phase: 'upload', at: Date.now() }
    publish(project)
    const firstImage = seg.first ? await uploadFrame(seg.first) : null
    const lastImage = seg.last ? await uploadFrame(seg.last) : null
    if (abort.signal.aborted) throw abort.signal.reason || new Error('已停止')
    const seed = c.seedMode === 'fixed' ? (c.seed + seg.index) % Number.MAX_SAFE_INTEGER : Math.floor(Math.random() * 2 ** 47)
    const prefix = `dsh-videodirector/${String(project.gameId).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 24)}_t${project.turn}_s${String(seg.index + 1).padStart(2, '0')}`
    const workflow = buildH3Workflow({ config: c, prompt: seg.prompt, width: dims.width, height: dims.height, length, firstImage, lastImage, seed, filenamePrefix: prefix })
    const fingerprint = segmentFingerprint(seg)
    const stopWatch = comfy.watchProgress(clientId, msg => {
      if (!running || running.promptId !== msg?.data?.prompt_id) return
      if (msg.type === 'progress') {
        seg.progress = { phase: 'sampling', value: Number(msg.data.value) || 0, max: Number(msg.data.max) || 0, at: Date.now() }
        publish(project)
      } else if (msg.type === 'executing' && msg.data?.node) {
        const node = String(msg.data.node)
        const phase = ['20', '21', '22', '23', '24'].includes(node) ? 'loading' : ['60', '61', '62', '63'].includes(node) ? 'encoding' : (seg.progress?.phase === 'sampling' ? 'sampling' : 'preparing')
        if (phase !== seg.progress?.phase) { seg.progress = { ...(seg.progress || {}), phase, at: Date.now() }; publish(project) }
      }
    })
    try {
      const promptId = await comfy.submit(workflow, clientId)
      running.promptId = promptId
      seg.comfyPromptId = promptId
      seg.progress = { phase: 'queued', at: Date.now() }
      persistence.save()
      publish(project)
      const file = await comfy.waitForVideo(promptId, {
        signal: abort.signal,
        timeoutMs: c.jobTimeoutMinutes * 60 * 1000,
        onWaiting: ({ running: isRunning, ahead }) => {
          if (!isRunning && ahead > 0 && seg.progress?.phase !== 'sampling') {
            seg.progress = { phase: 'waiting', ahead, at: Date.now() }
            publish(project)
          }
        },
      })
      const dir = projectDir(outDir(), project.gameId, project.turn)
      const target = join(dir, `seg${String(seg.index + 1).padStart(2, '0')}_${Date.now().toString(36)}.mp4`)
      seg.progress = { phase: 'download', at: Date.now() }
      publish(project)
      await comfy.download(file, target, abort.signal)
      const old = seg.video ? fromRelative(outDir(), seg.video.file) : null
      seg.video = {
        file: toRelative(outDir(), target),
        width: Number(file?.metadata?.width) || dims.width,
        height: Number(file?.metadata?.height) || dims.height,
        frames: Number(file?.metadata?.frame_count) || length,
        seconds: Number(file?.metadata?.duration) || length / 24,
        seed,
        at: Date.now(),
        fingerprint,
        comfy: { filename: file.filename, subfolder: file.subfolder || '' },
      }
      if (old && old !== target) await rm(old, { force: true }).catch(() => {})
    } finally {
      stopWatch()
    }
  }

  async function pump() {
    if (pumping) return
    pumping = true
    try {
      while (queue.length) {
        const item = queue.shift()
        const project = doc.projects[item.key]
        const seg = project?.segments.find(s => s.id === item.segmentId)
        if (!project || !seg || seg.status !== 'queued') continue
        const abort = new AbortController()
        running = { key: item.key, segmentId: seg.id, abort, promptId: '' }
        seg.status = 'running'
        seg.error = ''
        seg.startedAt = Date.now()
        persistence.save()
        publish(project, 'progress', true)
        try {
          await runSegment(project, seg, abort)
          seg.status = 'done'
          seg.progress = null
          seg.comfyPromptId = ''
          log(`第 ${project.turn} 轮第 ${seg.index + 1} 段视频完成`)
          publish(project, 'final')
        } catch (error) {
          const stopped = abort.signal.aborted
          seg.status = stopped ? (seg.video ? 'done' : 'idle') : 'failed'
          seg.error = stopped ? '' : String(error?.message ?? error)
          seg.progress = null
          if (!stopped) warn(`第 ${project.turn} 轮第 ${seg.index + 1} 段失败：${seg.error}`)
        } finally {
          seg.finishedAt = Date.now()
          running = null
          persistence.save()
          publish(project, 'progress', true)
        }
      }
    } finally {
      pumping = false
    }
  }

  // ---------- 拼接 ----------
  function startConcat({ gameId, turn }) {
    const project = getProject(gameId, turn)
    if (!project) throw new Error('请先载入这一层')
    const key = projectKey(gameId, turn)
    if (concatJobs.get(key)?.running) throw new Error('正在拼接')
    const c = config()
    const segs = project.segments.filter(s => s.enabled !== false && s.video)
    if (!segs.length) throw new Error('还没有生成好的片段')
    const files = segs.map(s => fromRelative(outDir(), s.video.file))
    if (files.some(f => !fileExists(f))) throw new Error('有片段文件丢失，请重新生成对应片段')
    const enabledCount = project.segments.filter(s => s.enabled !== false).length
    const job = { running: true, error: '', startedAt: Date.now(), partial: segs.length < enabledCount }
    concatJobs.set(key, job)
    publish(project, 'progress', true)
    void (async () => {
      try {
        const trimFirst = segs.map((s, i) => i > 0 && segs[i - 1].index === s.index - 1)
        const width = segs[0].video.width
        const height = segs[0].video.height
        const output = join(projectDir(outDir(), gameId, turn), `turn${String(turn).padStart(4, '0')}_final_${Date.now().toString(36)}.mp4`)
        const { withAudio } = await ffmpeg.concat({ files, output, width, height, fps: 24, keepAudio: c.audioMode !== 'mute', trimFirst })
        const old = project.final?.file ? fromRelative(outDir(), project.final.file) : null
        const seconds = segs.reduce((sum, s, i) => sum + (Number(s.video.seconds) || 0) - (trimFirst[i] ? 1 / 24 : 0), 0)
        project.final = { file: toRelative(outDir(), output), at: Date.now(), seconds: Math.round(seconds * 10) / 10, width, height, segments: segs.length, withAudio, fingerprint: finalFingerprint(project) }
        if (old && old !== output) await rm(old, { force: true }).catch(() => {})
        persistence.save()
        log(`第 ${turn} 轮已拼接成片（${segs.length} 段，${project.final.seconds}s）`)
      } catch (error) {
        job.error = String(error?.message ?? error)
        warn(`第 ${turn} 轮拼接失败：${job.error}`)
      } finally {
        job.running = false
        job.finishedAt = Date.now()
        publish(project, 'final')
      }
    })()
    return projectView(project)
  }

  async function deleteFinal({ gameId, turn }) {
    const project = getProject(gameId, turn)
    if (!project?.final) return projectView(project)
    const full = fromRelative(outDir(), project.final.file)
    project.final = null
    if (full) await rm(full, { force: true }).catch(() => {})
    persistence.save()
    publish(project, 'final')
    return projectView(project)
  }

  // ---------- 楼层底部播放器数据 ----------
  function turnVideos({ gameId }) {
    const turns = {}
    for (const project of Object.values(doc.projects)) {
      if (project?.gameId !== gameId) continue
      const segs = project.segments.filter(s => s.enabled !== false && s.video)
      if (!project.final && !segs.length) continue
      turns[project.turn] = {
        turn: project.turn,
        final: project.final ? { url: `${videoUrl(project.final.file)}&v=${project.final.at}`, seconds: project.final.seconds, width: project.final.width, height: project.final.height } : null,
        segments: segs.map(s => ({ index: s.index, url: `${videoUrl(s.video.file)}&v=${s.video.at}`, seconds: s.video.seconds })),
        total: project.segments.filter(s => s.enabled !== false).length,
      }
    }
    return { gameId, turns }
  }

  // ---------- 环境自检 ----------
  async function checkEnv({ gameId = '' } = {}) {
    const c = config()
    const result = { comfy: { ok: false, url: c.comfyUrl }, nodes: { missing: [] }, models: { missing: [], lists: {} }, ffmpeg: { ok: false }, llm: null, outputDir: outDir() }
    try {
      const stats = await comfy.systemStats()
      const dev = Array.isArray(stats?.devices) ? stats.devices[0] : null
      result.comfy = {
        ok: true,
        url: c.comfyUrl,
        version: stats?.system?.comfyui_version || '',
        gpu: dev ? { name: String(dev.name || '').replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*cudaMallocAsync$/, ''), vramTotalGB: Math.round((dev.vram_total || 0) / 1073741824 * 10) / 10, vramFreeGB: Math.round((dev.vram_free || 0) / 1073741824 * 10) / 10 } : null,
      }
      const checks = await Promise.all(REQUIRED_NODES.map(async name => [name, await comfy.nodeExists(name)]))
      result.nodes.missing = checks.filter(([, ok]) => !ok).map(([name]) => name)
      const folders = ['diffusion_models', 'text_encoders', 'vae', 'loras']
      for (const folder of folders) result.models.lists[folder] = await comfy.listModels(folder)
      result.models.missing = requiredModels(c).filter(m => !result.models.lists[m.folder]?.includes(m.name))
    } catch (error) {
      result.comfy.error = String(error?.message ?? error)
    }
    try {
      const found = await ffmpeg.locate(true)
      result.ffmpeg = { ok: Boolean(found.path), path: found.path, version: found.version }
    } catch (error) {
      result.ffmpeg = { ok: false, error: String(error?.message ?? error) }
    }
    if (gameId) {
      try { result.llm = await resolveRoute(gameId) } catch (error) { result.llm = { error: String(error?.message ?? error) } }
    }
    return result
  }

  async function llmCatalog({ gameId = '' } = {}) {
    try {
      const data = await ctx.tavern.taskModels?.({ gameId })
      const list = Array.isArray(data?.catalog) ? data.catalog : []
      const out = []
      for (const item of list) {
        const provider = String(item?.provider ?? item?.providerId ?? '').trim()
        const models = Array.isArray(item?.models) ? item.models : [item]
        for (const m of models) {
          const model = String(m?.model ?? m?.modelId ?? m?.id ?? '').trim()
          const p = String(m?.provider ?? provider).trim()
          if (p && model) out.push({ provider: p, model, label: String(m?.label ?? m?.name ?? `${p} / ${model}`) })
        }
      }
      return { catalog: out.slice(0, 300), background: data?.background || null }
    } catch {
      return { catalog: [], background: null }
    }
  }

  // ---------- 启动恢复 ----------
  async function recoverInterrupted() {
    for (const project of Object.values(doc.projects)) {
      if (!project?.segments) continue
      for (const seg of project.segments) {
        if (seg.status === 'queued') { seg.status = seg.video ? 'done' : 'idle'; seg.progress = null }
        if (seg.status !== 'running') continue
        seg.progress = null
        const promptId = seg.comfyPromptId
        seg.status = seg.video ? 'done' : 'failed'
        seg.error = seg.video ? '' : '酒馆重启时这一段被中断，可重新生成'
        if (!promptId) continue
        try {
          const item = await comfy.history(promptId)
          const ok = item?.status?.completed || item?.status?.status_str === 'success'
          if (!ok) continue
          const file = Object.values(item.outputs || {}).flatMap(o => o?.images || o?.videos || []).find(f => /\.(mp4|webm|mov)$/i.test(String(f?.filename || '')))
          if (!file) continue
          const c = config()
          const target = join(projectDir(outDir(), project.gameId, project.turn), `seg${String(seg.index + 1).padStart(2, '0')}_${Date.now().toString(36)}.mp4`)
          await comfy.download(file, target)
          seg.video = { file: toRelative(outDir(), target), width: Number(file?.metadata?.width) || 0, height: Number(file?.metadata?.height) || 0, frames: Number(file?.metadata?.frame_count) || 0, seconds: Number(file?.metadata?.duration) || 0, seed: 0, at: Date.now(), fingerprint: segmentFingerprint(seg), comfy: { filename: file.filename, subfolder: file.subfolder || '' } }
          seg.status = 'done'
          seg.error = ''
          log(`已找回重启前完成的第 ${project.turn} 轮第 ${seg.index + 1} 段视频`)
        } catch { /* ComfyUI 不在线时保持 failed */ }
        seg.comfyPromptId = ''
      }
    }
    persistence.save()
  }

  function setConfig(next) {
    doc.config = normalizeConfig({ ...doc.config, ...(next && typeof next === 'object' ? next : {}) })
    uploaded.clear()
    persistence.save()
    return doc.config
  }

  function registerHandlers(handle) {
    handle('config/get', async () => ({ config: doc.config }))
    handle('config/set', async ({ config: next }) => ({ config: setConfig(next) }))
    handle('env/check', async payload => await checkEnv(payload))
    handle('llm/catalog', async payload => await llmCatalog(payload))
    handle('project/load', async payload => await loadProject(payload))
    handle('project/get', async ({ gameId, turn }) => ({ project: projectView(getProject(gameId, turn)) }))
    handle('project/segment', async payload => ({ project: updateSegment(payload) }))
    handle('project/clear-video', async payload => ({ project: await clearVideo(payload) }))
    handle('project/prompts', async payload => ({ project: startPromptJob(payload) }))
    handle('project/concat', async payload => ({ project: startConcat(payload) }))
    handle('project/delete-final', async payload => ({ project: await deleteFinal(payload) }))
    handle('queue/run', async payload => enqueue(payload))
    handle('queue/stop', async payload => stop(payload))
    handle('turn-videos', async payload => turnVideos(payload))
  }

  return { registerHandlers, recoverInterrupted, stopAll: () => { queue.length = 0; running?.abort.abort(new Error('插件停止')) }, _internals: { queue, projectView, loadProject, enqueue, pump, startConcat, startPromptJob, turnVideos, checkEnv } }
}
