// 视频导演台前端：控制器（所有宿主调用都在这里；UI 只调用这里暴露的动作）
import { DRAW_PLUGIN_ID, PLUGIN_ID, STATE_FINAL, STATE_PROGRESS } from '../rules/constants.mjs'

export function createController({ store, getUi, getChatId }) {
  let watchOff = []
  let pollTimer = null
  let turnVideosLoading = ''
  let refreshTimer = null

  const ui = () => {
    const value = getUi()
    if (!value?.callHost) throw new Error('Tavern UI 上下文尚未挂载')
    return value
  }
  const callHost = (method, payload = {}) => ui().callHost(`${PLUGIN_ID}/${method}`, payload)
  const callDraw = (method, payload = {}) => ui().callHost(`${DRAW_PLUGIN_ID}/${method}`, payload)
  const st = () => store.getState()
  const errText = error => String(error?.message ?? error ?? '未知错误')

  async function guarded(label, fn) {
    store.setState({ busyLabel: label, error: '' })
    try {
      return await fn()
    } catch (error) {
      store.setState({ error: errText(error) })
      return null
    } finally {
      store.setState({ busyLabel: '' })
    }
  }

  function applyProject(project) {
    if (!project) return
    const current = st()
    if (current.gameId && project.gameId !== current.gameId) return
    if (current.turn && project.turn !== current.turn) return
    const ids = new Set(project.segments.map(s => s.id))
    store.setState({ project, selectedIds: current.selectedIds.filter(id => ids.has(id)) })
    schedulePoll()
  }

  function hasActiveWork(project) {
    if (!project) return false
    return Boolean(project.promptJob?.running || project.concatJob?.running || project.segments.some(s => s.status === 'running' || s.status === 'queued'))
  }

  function schedulePoll() {
    if (pollTimer) return
    if (!hasActiveWork(st().project)) return
    pollTimer = setTimeout(async () => {
      pollTimer = null
      await refreshProject().catch(() => {})
    }, 3000)
  }

  function requestRefresh(turn) {
    const current = st()
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      if (current.turn && (!turn || Number(turn) === current.turn)) void refreshProject().catch(() => {})
    }, 250)
  }

  function watchGame(gameId) {
    for (const off of watchOff) { try { off() } catch { /* ignore */ } }
    watchOff = []
    const watch = getUi()?.watchState
    if (typeof watch !== 'function' || !gameId) return
    try { watchOff.push(watch(gameId, STATE_PROGRESS, payload => requestRefresh(payload?.turn))) } catch { /* ignore */ }
    try {
      watchOff.push(watch(gameId, STATE_FINAL, payload => {
        requestRefresh(payload?.turn)
        void loadTurnVideos(gameId, true)
      }))
    } catch { /* ignore */ }
  }

  async function mount(gameId) {
    if (!gameId) return
    if (st().gameId === gameId) return
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
    store.reset({ gameId, showSettings: st().showSettings })
    watchGame(gameId)
    void loadConfig()
    void loadTurnList()
    void checkEnv()
    void loadTurnVideos(gameId, true)
  }

  async function loadConfig() {
    try {
      const { config } = await callHost('config/get')
      store.setState({ config, configDraft: { ...config } })
    } catch (error) {
      store.setState({ error: errText(error) })
    }
  }

  async function checkEnv() {
    store.setState({ envLoading: true })
    try {
      const env = await callHost('env/check', { gameId: st().gameId })
      store.setState({ env })
    } catch (error) {
      store.setState({ env: { comfy: { ok: false, error: errText(error) } } })
    } finally {
      store.setState({ envLoading: false })
    }
  }

  async function loadLlmCatalog() {
    try {
      const { catalog } = await callHost('llm/catalog', { gameId: st().gameId })
      store.setState({ llmCatalog: Array.isArray(catalog) ? catalog : [] })
    } catch { /* ignore */ }
  }

  async function loadTurnList() {
    const gameId = st().gameId
    if (!gameId) return
    try {
      const res = await callDraw('shot/turn-list', { gameId, chatId: getChatId() })
      const turns = (Array.isArray(res?.turns) ? res.turns : [])
        .filter(t => Number(t.markerCount) >= 2)
        .map(t => ({ turn: Number(t.turn), markerCount: Number(t.markerCount) || 0, bound: Number(t.hostBound) || 0, preview: String(t.preview || '') }))
        .sort((a, b) => b.turn - a.turn)
      store.setState({ turnList: turns, latestTurn: Number(res?.latestTurn) || 0 })
    } catch (error) {
      store.setState({ notice: `读取配图楼层列表失败（需要启用配图助手插件）：${errText(error)}` })
    }
  }

  function setDraftConfig(patch) {
    store.setState({ configDraft: { ...(st().configDraft || {}), ...patch } })
  }

  async function saveConfig() {
    store.setState({ configSaving: true, error: '' })
    try {
      const { config } = await callHost('config/set', { config: st().configDraft })
      store.setState({ config, configDraft: { ...config }, notice: '设置已保存' })
      void checkEnv()
    } catch (error) {
      store.setState({ error: errText(error) })
    } finally {
      store.setState({ configSaving: false })
    }
  }

  /** 从配图助手读出该层分镜（图片 + 提示词 + 锚点），交给宿主规划视频片段。 */
  async function loadTurn(turnInput) {
    const gameId = st().gameId
    const turn = Number(turnInput) || st().latestTurn
    if (!gameId) { store.setState({ error: '请先打开一局游戏' }); return }
    if (!(turn > 0)) { store.setState({ error: '请输入楼层号' }); return }
    store.setState({ turn, turnInput: String(turn), project: null, selectedIds: [], promptDrafts: {}, previewId: '' })
    await guarded(`载入第 ${turn} 轮分镜…`, async () => {
      const chatId = getChatId()
      const loaded = await callDraw('shot/load-turn', { gameId, chatId, turn })
      const draft = loaded?.draft || {}
      const slots = Array.isArray(draft.slots) ? draft.slots : []
      const shotsById = new Map((Array.isArray(draft.shots) ? draft.shots : []).map(s => [s.slotId, s]))
      const drawings = loaded?.drawings && typeof loaded.drawings === 'object' ? loaded.drawings : {}
      const count = Math.max(Number(loaded?.markerCount) || 0, slots.length)
      const storyboard = []
      for (let slot = 0; slot < count; slot += 1) {
        const shot = shotsById.get(slots[slot]) || null
        const drawing = drawings[slot] || null
        storyboard.push({
          slot,
          slotId: slots[slot] || '',
          title: String(shot?.shot || ''),
          prompt: String(shot?.prompt || drawing?.prompt || ''),
          anchor: String(shot?.anchor || ''),
          imageUrl: String(drawing?.imageUrl || ''),
        })
      }
      const res = await callHost('project/load', { gameId, chatId, turn, storyboard })
      store.setState({
        storyboardInfo: { markerCount: count, imageCount: res.imageCount, missingSlots: res.missingSlots || [] },
        notice: res.imageCount < 2 ? `第 ${turn} 轮只有 ${res.imageCount} 张本地配图，至少要 2 张才能做首尾帧过渡` : '',
      })
      applyProject(res.project)
    })
  }

  async function refreshProject() {
    const { gameId, turn } = st()
    if (!gameId || !turn) return
    try {
      const { project } = await callHost('project/get', { gameId, turn })
      if (project) applyProject(project)
    } catch { /* ignore */ }
  }

  const ids = list => (Array.isArray(list) && list.length ? list : null)

  async function writePrompts({ onlySelected = false, onlyEmpty = false, segmentIds = null } = {}) {
    const { gameId, turn, selectedIds } = st()
    const targets = segmentIds || (onlySelected ? selectedIds : null)
    if (onlySelected && !targets?.length) { store.setState({ error: '请先勾选片段' }); return }
    await guarded('提交写提示词任务…', async () => {
      const { project } = await callHost('project/prompts', { gameId, turn, segmentIds: ids(targets), onlyEmpty })
      store.setState({ notice: '导演模型正在写视频提示词，完成后会自动刷新', promptDrafts: {} })
      applyProject(project)
    })
  }

  async function runVideos({ onlySelected = false, segmentIds = null, force = false } = {}) {
    const { gameId, turn, selectedIds } = st()
    const targets = segmentIds || (onlySelected ? selectedIds : null)
    if (onlySelected && !targets?.length) { store.setState({ error: '请先勾选片段' }); return }
    await flushPromptDrafts()
    await guarded('加入生成队列…', async () => {
      const res = await callHost('queue/run', { gameId, turn, segmentIds: ids(targets), force })
      store.setState({ notice: `已加入队列 ${res.added} 段，ComfyUI 会一段一段地生成${res.skippedNoPrompt?.length ? `（第 ${res.skippedNoPrompt.join('、')} 段没有提示词，已跳过）` : ''}` })
      applyProject(res.project)
    })
  }

  async function stop() {
    const { gameId, turn } = st()
    await guarded('停止中…', async () => {
      await callHost('queue/stop', { gameId, turn })
      store.setState({ notice: '已停止：排队中的片段已撤回，正在生成的那段已通知 ComfyUI 中断' })
      await refreshProject()
    })
  }

  async function concat() {
    const { gameId, turn, project } = st()
    const missing = project ? project.segments.filter(s => s.enabled !== false && (!s.video || s.stale)).length : 0
    await guarded('提交拼接任务…', async () => {
      const res = await callHost('project/concat', { gameId, turn })
      store.setState({ notice: missing ? `正在拼接（还有 ${missing} 段没生成或已过期，成片里会缺这些段）` : '正在用 ffmpeg 拼接成片…' })
      applyProject(res.project)
    })
  }

  async function deleteFinal() {
    const { gameId, turn } = st()
    await guarded('删除成片…', async () => {
      const res = await callHost('project/delete-final', { gameId, turn })
      applyProject(res.project)
      void loadTurnVideos(gameId, true)
    })
  }

  function editPrompt(segmentId, text) {
    store.setState({ promptDrafts: { ...st().promptDrafts, [segmentId]: text } })
  }

  async function commitPrompt(segmentId) {
    const drafts = st().promptDrafts
    if (!(segmentId in drafts)) return
    const text = drafts[segmentId]
    const seg = st().project?.segments.find(s => s.id === segmentId)
    const rest = { ...drafts }
    delete rest[segmentId]
    if (!seg || seg.prompt === text) { store.setState({ promptDrafts: rest }); return }
    await updateSegment(segmentId, { prompt: text })
    store.setState({ promptDrafts: rest })
  }

  async function flushPromptDrafts() {
    for (const id of Object.keys(st().promptDrafts)) await commitPrompt(id)
  }

  async function updateSegment(segmentId, patch) {
    const { gameId, turn } = st()
    try {
      const { project } = await callHost('project/segment', { gameId, turn, segmentId, patch })
      applyProject(project)
    } catch (error) {
      store.setState({ error: errText(error) })
    }
  }

  async function clearVideo(segmentId) {
    const { gameId, turn } = st()
    await guarded('删除片段视频…', async () => {
      const { project } = await callHost('project/clear-video', { gameId, turn, segmentId })
      applyProject(project)
    })
  }

  function toggleSelect(segmentId) {
    const current = st().selectedIds
    store.setState({ selectedIds: current.includes(segmentId) ? current.filter(id => id !== segmentId) : current.concat(segmentId) })
  }

  function selectBy(mode) {
    const segs = st().project?.segments || []
    if (mode === 'none') return store.setState({ selectedIds: [] })
    if (mode === 'all') return store.setState({ selectedIds: st().selectedIds.length === segs.length ? [] : segs.map(s => s.id) })
    if (mode === 'pending') return store.setState({ selectedIds: segs.filter(s => s.enabled !== false && (!s.video || s.stale)).map(s => s.id) })
    if (mode === 'failed') return store.setState({ selectedIds: segs.filter(s => s.status === 'failed').map(s => s.id) })
    return undefined
  }

  function toggleExpanded(segmentId) {
    store.setState({ expanded: { ...st().expanded, [segmentId]: !st().expanded[segmentId] } })
  }

  function setPreview(segmentId) {
    store.setState({ previewId: st().previewId === segmentId ? '' : segmentId })
  }

  async function loadTurnVideos(gameId, force = false) {
    if (!gameId) return
    if (!force && (st().turnVideos.gameId === gameId || turnVideosLoading === gameId)) return
    turnVideosLoading = gameId
    try {
      const res = await callHost('turn-videos', { gameId })
      if (st().gameId && st().gameId !== gameId) return
      store.setState({ turnVideos: { gameId, turns: res?.turns || {} } })
    } catch { /* ignore */ } finally {
      if (turnVideosLoading === gameId) turnVideosLoading = ''
    }
  }

  function dispose() {
    for (const off of watchOff) { try { off() } catch { /* ignore */ } }
    watchOff = []
    if (pollTimer) clearTimeout(pollTimer)
    if (refreshTimer) clearTimeout(refreshTimer)
  }

  return {
    mount,
    loadConfig,
    checkEnv,
    loadLlmCatalog,
    loadTurnList,
    setDraftConfig,
    saveConfig,
    loadTurn,
    refreshProject,
    writePrompts,
    runVideos,
    stop,
    concat,
    deleteFinal,
    editPrompt,
    commitPrompt,
    updateSegment,
    clearVideo,
    toggleSelect,
    selectBy,
    toggleExpanded,
    setPreview,
    loadTurnVideos,
    setTurnInput: value => store.setState({ turnInput: value }),
    toggleSettings: () => {
      const open = !st().showSettings
      store.setState({ showSettings: open })
      if (open && !st().llmCatalog.length) void loadLlmCatalog()
    },
    dismiss: () => store.setState({ error: '', notice: '' }),
    dispose,
  }
}
