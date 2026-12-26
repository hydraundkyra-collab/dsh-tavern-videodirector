// 视频导演台：面板纯视图（只读 state、只调 actions）
import { PLUGIN_VERSION } from '../../rules/constants.mjs'
import { UI } from './styles.mjs'

const PHASE_TEXT = {
  upload: '上传首尾帧',
  queued: '已提交 ComfyUI',
  waiting: 'ComfyUI 排队中',
  loading: '加载模型',
  preparing: '准备中',
  sampling: '采样中',
  encoding: '解码/编码视频',
  download: '下载视频',
}

function statusBadge(h, seg) {
  if (seg.status === 'running') return h('span', { style: UI.info }, '生成中')
  if (seg.status === 'queued') return h('span', { style: UI.muted }, seg.queuePosition ? `排队 #${seg.queuePosition}` : '排队中')
  if (seg.status === 'failed') return h('span', { style: UI.bad }, '失败')
  if (seg.video && seg.stale) return h('span', { style: UI.warn }, '提示词已改·需重生')
  if (seg.video) return h('span', { style: UI.ok }, '已生成')
  if (seg.prompt) return h('span', { style: UI.muted }, '待生成')
  return h('span', { style: UI.muted }, '缺提示词')
}

function progressLine(h, seg) {
  const p = seg.progress
  if (seg.status !== 'running' || !p) return null
  let text = PHASE_TEXT[p.phase] || '处理中'
  if (p.phase === 'waiting' && p.ahead) text += `（前面 ${p.ahead} 个任务）`
  let pct = null
  if (p.phase === 'sampling' && p.max > 0) {
    pct = Math.round((p.value / p.max) * 100)
    text += ` ${p.value}/${p.max}`
  }
  const elapsed = seg.startedAt ? Math.max(0, Math.round((Date.now() - seg.startedAt) / 1000)) : 0
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
    h('div', { style: UI.hint }, `${text} · 已用 ${elapsed}s`),
    pct !== null ? h('div', { style: UI.progressTrack }, h('div', { style: { width: `${pct}%`, height: '100%', background: 'rgba(74,144,226,.8)' } })) : null)
}

function EnvCard({ React, state, actions }) {
  const h = React.createElement
  const env = state.env
  const chips = []
  if (!env) {
    chips.push(h('span', { key: 'l', style: UI.muted }, state.envLoading ? '检查环境中…' : '尚未检查环境'))
  } else {
    const comfy = env.comfy || {}
    chips.push(h('span', { key: 'c', style: comfy.ok ? UI.ok : UI.bad, title: comfy.error || comfy.url },
      comfy.ok ? `ComfyUI ${comfy.version || ''}${comfy.gpu ? ` · ${comfy.gpu.name} ${comfy.gpu.vramTotalGB}GB` : ''}` : 'ComfyUI 连不上'))
    if (comfy.ok) {
      const missingNodes = env.nodes?.missing || []
      chips.push(h('span', { key: 'n', style: missingNodes.length ? UI.bad : UI.ok, title: missingNodes.join(', ') },
        missingNodes.length ? `缺节点 ${missingNodes.length}` : 'H3 节点就绪'))
      const missingModels = env.models?.missing || []
      chips.push(h('span', { key: 'm', style: missingModels.length ? UI.bad : UI.ok, title: missingModels.map(m => `${m.label}: ${m.folder}/${m.name}`).join('\n') },
        missingModels.length ? `缺模型 ${missingModels.length}` : '模型齐全'))
    }
    chips.push(h('span', { key: 'f', style: env.ffmpeg?.ok ? UI.ok : UI.warn, title: env.ffmpeg?.path || env.ffmpeg?.error || '' },
      env.ffmpeg?.ok ? 'ffmpeg 就绪' : '没有 ffmpeg（无法拼接）'))
    if (env.llm) {
      chips.push(h('span', { key: 'llm', style: env.llm.error ? UI.bad : UI.info, title: env.llm.error || '' },
        env.llm.error ? '导演模型未配置' : `导演模型 ${env.llm.model}`))
    }
  }
  const missingModels = env?.models?.missing || []
  return h('div', { style: UI.card },
    h('div', { style: { ...UI.row, justifyContent: 'space-between' } },
      h('span', { style: UI.title }, `🎞 视频导演台 v${PLUGIN_VERSION}`),
      h('div', { style: UI.row },
        h('button', { type: 'button', style: UI.smallBtn, disabled: state.envLoading, onClick: () => { void actions.checkEnv() } }, state.envLoading ? '检查中…' : '检查环境'),
        h('button', { type: 'button', style: UI.smallBtn, onClick: actions.toggleSettings }, state.showSettings ? '收起设置' : '⚙ 设置'))),
    h('div', { style: UI.row }, ...chips),
    env?.comfy?.ok && missingModels.length
      ? h('div', { style: UI.warnBox },
        '还缺这些模型文件（放到 ComfyUI 对应目录后点「检查环境」）：',
        h('ul', { style: { margin: '3px 0 0', paddingLeft: 18 } }, ...missingModels.map(m => h('li', { key: m.folder + m.name }, `${m.label}：models/${m.folder}/${m.name}`))))
      : null,
    env?.comfy && !env.comfy.ok && env.comfy.error ? h('div', { style: UI.errorBox }, env.comfy.error) : null)
}

function TurnCard({ React, state, actions }) {
  const h = React.createElement
  const info = state.storyboardInfo
  const project = state.project
  return h('div', { style: UI.card },
    h('div', { style: UI.row },
      h('b', null, '楼层'),
      h('input', {
        type: 'number',
        min: 1,
        style: { ...UI.input, width: 76 },
        value: state.turnInput,
        placeholder: state.latestTurn ? String(state.latestTurn) : '轮次',
        onChange: event => actions.setTurnInput(event.target.value),
        onKeyDown: event => { if (event.key === 'Enter') void actions.loadTurn(state.turnInput) },
      }),
      h('button', { type: 'button', style: UI.primaryBtn, disabled: Boolean(state.busyLabel), onClick: () => { void actions.loadTurn(state.turnInput) } }, '载入分镜'),
      state.turnList.length
        ? h('select', {
          style: { ...UI.input, maxWidth: 230 },
          value: '',
          onChange: event => { if (event.target.value) void actions.loadTurn(event.target.value) },
        },
        h('option', { value: '' }, `有配图的楼层（${state.turnList.length}）…`),
        ...state.turnList.slice(0, 300).map(t => h('option', { key: t.turn, value: String(t.turn) }, `第 ${t.turn} 轮 · ${t.markerCount} 图位 · 已画 ${t.bound}${t.preview ? ` · ${t.preview.slice(0, 14)}` : ''}`)))
        : h('button', { type: 'button', style: UI.smallBtn, onClick: () => { void actions.loadTurnList() } }, '刷新楼层列表')),
    project
      ? h('div', { style: UI.hint },
        `第 ${project.turn} 轮 · 本地配图 ${info?.imageCount ?? '?'} / ${info?.markerCount ?? '?'} 张 · 片段 ${project.totals.segments} 段 · 有提示词 ${project.totals.prompted} · 已出片 ${project.totals.done} · 预计总长 ${project.totals.seconds}s`,
        info?.missingSlots?.length ? `（图位 ${info.missingSlots.map(s => s + 1).join('、')} 没有本地图片，已跳过）` : '')
      : h('div', { style: UI.hint }, '先在配图助手里把这一层的图都画好，再在这里载入。每两张相邻配图会生成一段首尾帧过渡视频，最后一张图再接一段收尾。'))
}

function ActionCard({ React, state, actions }) {
  const h = React.createElement
  const project = state.project
  if (!project) return null
  const busy = Boolean(state.busyLabel)
  const promptJob = project.promptJob
  const concatJob = project.concatJob
  const queueActive = project.segments.some(s => s.status === 'running' || s.status === 'queued')
  const selected = state.selectedIds.length
  const final = project.final
  return h('div', { style: UI.card },
    h('div', { style: UI.row },
      h('button', { type: 'button', style: UI.primaryBtn, disabled: busy || promptJob?.running, onClick: () => { void actions.writePrompts({ onlyEmpty: project.totals.prompted > 0 && project.totals.prompted < project.totals.segments }) } },
        promptJob?.running ? `写提示词中 ${promptJob.done}/${promptJob.total}…` : (project.totals.prompted > 0 && project.totals.prompted < project.totals.segments ? '① 补写缺的提示词' : '① AI 写视频提示词')),
      h('button', { type: 'button', style: UI.primaryBtn, disabled: busy || promptJob?.running, onClick: () => { void actions.runVideos({}) } }, '② 生成未完成的片段'),
      h('button', { type: 'button', style: UI.primaryBtn, disabled: busy || concatJob?.running || project.totals.done === 0, onClick: () => { void actions.concat() } },
        concatJob?.running ? '拼接中…' : '③ 拼接成片'),
      queueActive ? h('button', { type: 'button', style: UI.dangerBtn, onClick: () => { void actions.stop() } }, '■ 停止生成') : null),
    h('div', { style: UI.row },
      h('span', { style: UI.hint }, `已选 ${selected} 段：`),
      h('button', { type: 'button', style: UI.smallBtn, onClick: () => actions.selectBy('all') }, selected === project.segments.length ? '取消全选' : '全选'),
      h('button', { type: 'button', style: UI.smallBtn, onClick: () => actions.selectBy('pending') }, '选未完成'),
      project.segments.some(s => s.status === 'failed') ? h('button', { type: 'button', style: UI.smallBtn, onClick: () => actions.selectBy('failed') }, '选失败的') : null,
      h('button', { type: 'button', style: UI.smallBtn, disabled: !selected || busy || promptJob?.running, onClick: () => { void actions.writePrompts({ onlySelected: true }) } }, '🔄 重写选中提示词'),
      h('button', { type: 'button', style: UI.smallBtn, disabled: !selected || busy, onClick: () => { void actions.runVideos({ onlySelected: true }) } }, '🎬 (重新)生成选中')),
    promptJob?.error ? h('div', { style: UI.warnBox }, promptJob.error) : null,
    concatJob?.error ? h('div', { style: UI.errorBox }, `拼接失败：${concatJob.error}`) : null,
    final
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: UI.row },
          h('b', null, '成片'),
          h('span', { style: UI.hint }, `${final.seconds}s · ${final.width}×${final.height} · ${final.segments} 段${final.withAudio ? ' · 含音频' : ' · 无音频'}`),
          final.stale ? h('span', { style: UI.warn }, '片段有更新，可重新拼接') : h('span', { style: UI.ok }, '已放到楼层底部'),
          h('button', { type: 'button', style: UI.dangerBtn, onClick: () => { void actions.deleteFinal() } }, '删除成片')),
        h('video', { key: final.url, src: final.url, controls: true, preload: 'metadata', style: UI.video }))
      : null)
}

function Field(h, label, control, hint) {
  return [
    h('label', { key: `${label}-l`, style: { opacity: .85 } }, label),
    h('div', { key: `${label}-c`, style: { display: 'flex', flexDirection: 'column', gap: 2 } }, control, hint ? h('span', { style: UI.hint }, hint) : null),
  ]
}

function SettingsCard({ React, state, actions }) {
  const h = React.createElement
  if (!state.showSettings) return null
  const d = state.configDraft
  if (!d) return h('div', { style: UI.card }, '读取设置中…')
  const lists = state.env?.models?.lists || {}
  const set = patch => actions.setDraftConfig(patch)
  const text = (key, props = {}) => h('input', { type: 'text', style: { ...UI.input, width: '100%' }, value: d[key] ?? '', onChange: e => set({ [key]: e.target.value }), ...props })
  const number = (key, props = {}) => h('input', { type: 'number', style: { ...UI.input, width: 90 }, value: d[key] ?? '', onChange: e => set({ [key]: e.target.value === '' ? '' : Number(e.target.value) }), ...props })
  const check = (key, label) => h('label', { style: { display: 'inline-flex', gap: 4, alignItems: 'center' } },
    h('input', { type: 'checkbox', checked: Boolean(d[key]), onChange: e => set({ [key]: e.target.checked }) }), label)
  const modelSelect = (key, folder) => {
    const options = [...new Set([d[key], ...(lists[folder] || [])].filter(Boolean))]
    if (!options.length) return text(key)
    return h('select', { style: { ...UI.input, width: '100%' }, value: d[key] || '', onChange: e => set({ [key]: e.target.value }) },
      ...options.map(name => h('option', { key: name, value: name }, (lists[folder] || []).includes(name) ? name : `${name}（ComfyUI 里没有）`)))
  }
  const llmOptions = state.llmCatalog || []
  return h('div', { style: UI.card },
    h('b', null, '设置'),
    h('div', { style: UI.fieldGrid },
      ...Field(h, 'ComfyUI 地址', text('comfyUrl'), '本机 ComfyUI 默认 http://127.0.0.1:8188；用租的显卡就填 SSH 隧道映射到本机的地址'),
      ...Field(h, '视频主模型', modelSelect('unetName', 'diffusion_models'), '要用 fl2va（首尾帧）版本'),
      ...Field(h, '文本编码器', modelSelect('clipName', 'text_encoders')),
      ...Field(h, '视频 VAE', modelSelect('videoVaeName', 'vae')),
      ...Field(h, '音频 VAE', modelSelect('audioVaeName', 'vae')),
      ...Field(h, '加速 LoRA', h('div', { style: UI.row }, check('loraEnabled', '启用'), h('div', { style: { flex: '1 1 200px' } }, modelSelect('loraName', 'loras'))), '4 步 LoRA 配 4 步、8 步 LoRA 配 8 步'),
      ...Field(h, '采样步数', h('div', { style: UI.row }, '用 LoRA', number('loraSteps', { min: 1, max: 30 }), '不用 LoRA', number('steps', { min: 1, max: 80 }))),
      ...Field(h, '短边像素', number('shortEdge', { min: 256, max: 768, step: 32 }), 'H3 原生 768；显存紧张可降到 640 / 512'),
      ...Field(h, '单段时长', h('div', { style: UI.row }, number('minSeconds', { min: 2, max: 15 }), '到', number('maxSeconds', { min: 2, max: 15 }), '秒'), '模型训练范围约 5–15 秒'),
      ...Field(h, '音频', h('select', { style: UI.input, value: d.audioMode, onChange: e => set({ audioMode: e.target.value }) },
        h('option', { value: 'full' }, '环境音 + 音效 + 台词（中文）'),
        h('option', { value: 'sfx' }, '只要环境音和音效'),
        h('option', { value: 'mute' }, '不要声音（成片静音）'))),
      ...Field(h, '片段规划', h('div', { style: UI.row }, check('includeTail', '最后一张图接收尾段'), check('includeHead', '第一张图前加开场段'))),
      ...Field(h, '随机种子', h('div', { style: UI.row },
        h('select', { style: UI.input, value: d.seedMode, onChange: e => set({ seedMode: e.target.value }) }, h('option', { value: 'random' }, '每次随机'), h('option', { value: 'fixed' }, '固定')),
        d.seedMode === 'fixed' ? number('seed') : null)),
      ...Field(h, '导演模型', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        llmOptions.length
          ? h('select', {
            style: { ...UI.input, width: '100%' },
            value: d.provider && d.model ? `${d.provider}\u0000${d.model}` : '',
            onChange: e => { const [provider = '', model = ''] = e.target.value.split('\u0000'); set({ provider, model }) },
          }, h('option', { value: '' }, '跟随酒馆后台模型'), ...llmOptions.map(m => h('option', { key: `${m.provider}/${m.model}`, value: `${m.provider}\u0000${m.model}` }, m.label)))
          : h('div', { style: UI.row }, h('input', { type: 'text', placeholder: 'provider', style: { ...UI.input, width: 110 }, value: d.provider, onChange: e => set({ provider: e.target.value }) }), h('input', { type: 'text', placeholder: 'model（留空=后台模型）', style: { ...UI.input, flex: '1 1 140px' }, value: d.model, onChange: e => set({ model: e.target.value }) })),
        h('div', { style: UI.row }, '每批', number('batchSize', { min: 1, max: 10 }), '段 · 温度', number('temperature', { min: 0, max: 2, step: 0.1 }),
          h('select', { style: UI.input, value: d.promptLanguage, onChange: e => set({ promptLanguage: e.target.value }) }, h('option', { value: 'en' }, '英文提示词'), h('option', { value: 'zh' }, '中文提示词')),
          check('inheritHostSystem', '继承酒馆系统提示')))),
      ...Field(h, '补充说明', h('textarea', { style: { ...UI.textarea, minHeight: 60 }, value: d.styleNotes, placeholder: '例如：统一电影感暖色调、镜头运动克制、人物外貌以首帧为准……', onChange: e => set({ styleNotes: e.target.value }) })),
      ...Field(h, '输出目录', text('outputDir', { placeholder: '留空 = 用户「视频」文件夹\\DSH-VideoDirector' }), state.env?.outputDir ? `当前使用：${state.env.outputDir}` : ''),
      ...Field(h, 'ffmpeg 路径', text('ffmpegPath', { placeholder: '留空 = 自动查找（系统 PATH 或 酒馆目录\\tools\\ffmpeg\\bin）' }), state.env?.ffmpeg?.path ? `当前使用：${state.env.ffmpeg.path}` : '拼接成片需要 ffmpeg，Windows 可用 winget install Gyan.FFmpeg 安装'),
      ...Field(h, '单段超时', h('div', { style: UI.row }, number('jobTimeoutMinutes', { min: 3, max: 240 }), '分钟'))),
    h('div', { style: UI.row },
      h('button', { type: 'button', style: UI.primaryBtn, disabled: state.configSaving, onClick: () => { void actions.saveConfig() } }, state.configSaving ? '保存中…' : '保存设置'),
      h('button', { type: 'button', style: UI.smallBtn, onClick: () => { void actions.loadConfig() } }, '放弃修改')))
}

function SegmentCard({ React, state, actions, seg }) {
  const h = React.createElement
  const selected = state.selectedIds.includes(seg.id)
  const draft = Object.prototype.hasOwnProperty.call(state.promptDrafts, seg.id) ? state.promptDrafts[seg.id] : seg.prompt
  const locked = seg.status === 'running' || seg.status === 'queued'
  const expanded = Boolean(state.expanded[seg.id])
  const kindLabel = seg.kind === 'tail' ? `图 ${seg.fromSlot + 1} → 收尾` : seg.kind === 'head' ? `开场 → 图 ${seg.toSlot + 1}` : `图 ${seg.fromSlot + 1} → 图 ${seg.toSlot + 1}`
  const thumb = (frame, label) => (frame?.url
    ? h('img', { src: frame.url, style: UI.thumb, title: label, loading: 'lazy' })
    : h('div', { style: UI.thumbEmpty }, label))
  return h('div', {
    style: {
      ...UI.card,
      opacity: seg.enabled === false ? 0.55 : 1,
      borderColor: selected ? 'rgba(110,175,255,.72)' : 'rgba(128,128,128,.24)',
      background: selected ? 'rgba(74,144,226,.08)' : UI.card.background,
    },
  },
  h('div', { style: UI.row },
    h('input', { type: 'checkbox', checked: selected, onChange: () => actions.toggleSelect(seg.id), title: '勾选后可批量重写提示词或重新生成' }),
    h('b', { style: { cursor: 'pointer' }, onClick: () => actions.toggleSelect(seg.id) }, `#${seg.index + 1}`),
    h('span', { style: UI.hint }, kindLabel),
    statusBadge(h, seg),
    h('span', { style: { flex: '1 1 auto' } }),
    h('label', { style: { ...UI.hint, display: 'inline-flex', alignItems: 'center', gap: 3 } },
      '时长',
      h('input', {
        type: 'number', min: 2, max: 15, style: { ...UI.input, width: 52 }, value: seg.duration, disabled: locked,
        onChange: e => { void actions.updateSegment(seg.id, { duration: Number(e.target.value) }) },
      }), 's'),
    h('label', { style: { ...UI.hint, display: 'inline-flex', alignItems: 'center', gap: 3 }, title: '取消勾选后，这一段不生成也不进成片' },
      h('input', { type: 'checkbox', checked: seg.enabled !== false, disabled: locked, onChange: e => { void actions.updateSegment(seg.id, { enabled: e.target.checked }) } }), '入片')),
  h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
    h('div', { style: UI.thumbs },
      thumb(seg.first, '无首帧'),
      h('span', { style: { opacity: .6 } }, '→'),
      thumb(seg.last, '自由收尾')),
    h('div', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 } },
      h('div', {
        style: { ...UI.hint, cursor: 'pointer', whiteSpace: expanded ? 'pre-wrap' : 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
        title: expanded ? '点击收起' : '点击展开这一段对应的正文',
        onClick: () => actions.toggleExpanded(seg.id),
      }, `📖 ${seg.text || '（两张图之间没有正文）'}`),
      progressLine(h, seg),
      seg.status === 'failed' && seg.error ? h('div', { style: UI.errorBox }, seg.error) : null)),
  h('textarea', {
    style: UI.textarea,
    value: draft,
    disabled: locked,
    placeholder: '视频提示词：点上方「① AI 写视频提示词」自动生成，也可以直接手写（描述镜头运动、动作时间线和声音）',
    onChange: e => actions.editPrompt(seg.id, e.target.value),
    onBlur: () => { void actions.commitPrompt(seg.id) },
  }),
  h('div', { style: UI.row },
    h('button', { type: 'button', style: UI.smallBtn, disabled: locked || Boolean(state.project?.promptJob?.running), onClick: () => { void actions.writePrompts({ segmentIds: [seg.id] }) } }, '🔄 重写提示词'),
    h('button', { type: 'button', style: UI.smallBtn, disabled: locked || !String(draft || '').trim(), onClick: () => { void actions.runVideos({ segmentIds: [seg.id], force: true }) } }, seg.video ? '🎬 重新生成' : '🎬 生成本段'),
    seg.video ? h('button', { type: 'button', style: UI.smallBtn, onClick: () => actions.setPreview(seg.id) }, state.previewId === seg.id ? '收起预览' : '▶ 预览') : null,
    seg.video && !locked ? h('button', { type: 'button', style: UI.dangerBtn, onClick: () => { void actions.clearVideo(seg.id) } }, '删除视频') : null,
    seg.video ? h('span', { style: UI.hint }, `${seg.video.width}×${seg.video.height} · ${Math.round((seg.video.seconds || 0) * 10) / 10}s · seed ${seg.video.seed}`) : null),
  state.previewId === seg.id && seg.videoUrl ? h('video', { key: seg.videoUrl, src: seg.videoUrl, controls: true, autoPlay: true, preload: 'metadata', style: UI.video }) : null)
}

export function Panel({ React, state, actions }) {
  const h = React.createElement
  const project = state.project
  return h('div', { style: UI.root },
    h('div', { style: UI.stack },
      h(EnvCard, { React, state, actions }),
      h(SettingsCard, { React, state, actions }),
      h(TurnCard, { React, state, actions }),
      state.error ? h('div', { style: UI.errorBox, onClick: actions.dismiss, title: '点击关闭' }, state.error) : null,
      state.notice ? h('div', { style: UI.noticeBox, onClick: actions.dismiss, title: '点击关闭' }, state.notice) : null,
      state.busyLabel ? h('div', { style: UI.hint }, state.busyLabel) : null,
      h(ActionCard, { React, state, actions }),
      project && !project.segments.length
        ? h('div', { style: UI.warnBox }, '这一层没有可用的片段：至少需要 2 张已经画好、保存在本地的配图。')
        : null,
      ...(project ? project.segments.map(seg => h(SegmentCard, { key: seg.id, React, state, actions, seg })) : [])))
}
