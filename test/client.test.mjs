import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const APP_MODULES = process.env.VD_REACT_ROOT || 'G:\\DSH-Tavern\\app\\package.json'
const hasReact = existsSync(APP_MODULES) && existsSync(APP_MODULES.replace(/package\.json$/, 'node_modules\\react\\package.json'))

function loadClient() {
  const require = createRequire(APP_MODULES)
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let spec = null
  const sandbox = { window: { __ModuleLoader__: { load(s) { spec = s } } }, console, setTimeout, clearTimeout, URL, URLSearchParams }
  sandbox.globalThis = sandbox.window
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  const plugin = spec.factory(name => (name === 'react' ? React : {}))
  return { React, renderToStaticMarkup, plugin, sandbox }
}

const PROJECT = {
  gameId: 'g1',
  turn: 3,
  textVersion: 'v',
  segments: [
    { id: 'pair:a>b', index: 0, kind: 'pair', fromSlot: 0, toSlot: 1, first: { url: '/a.png' }, last: { url: '/b.png' }, text: '她回头看他。', duration: 6, prompt: 'Cinematic shot, slow push-in.', enabled: true, status: 'done', video: { file: 'x.mp4', width: 768, height: 1120, seconds: 6.6, seed: 1 }, videoUrl: '/v/x.mp4', stale: false },
    { id: 'pair:b>c', index: 1, kind: 'pair', fromSlot: 1, toSlot: 2, first: { url: '/b.png' }, last: { url: '/c.png' }, text: '两人相拥。', duration: 5, prompt: 'Orbit shot.', enabled: true, status: 'running', progress: { phase: 'sampling', value: 2, max: 4 }, startedAt: Date.now() - 5000, video: null, stale: false },
    { id: 'tail:c>-', index: 2, kind: 'tail', fromSlot: 2, toSlot: -1, first: { url: '/c.png' }, last: null, text: '', duration: 5, prompt: '', enabled: true, status: 'failed', error: 'ComfyUI 出错：OOM', video: null, stale: false },
  ],
  final: { url: '/v/final.mp4', seconds: 12.3, width: 768, height: 1120, segments: 2, withAudio: true, stale: true },
  promptJob: null,
  concatJob: null,
  totals: { segments: 3, prompted: 2, done: 1, seconds: 16 },
}

test('client bundle registers panel, floor player and message action, and renders all panel states with real React', { skip: !hasReact && 'React not found' }, async () => {
  const { React, renderToStaticMarkup, plugin, sandbox } = loadClient()
  assert.equal(plugin.name, 'dsh-tavern-videodirector')
  const registered = {}
  const calls = []
  const tavernUi = {
    registerPanel(def) { registered.panel = def },
    registerTurnView(def) { registered.turnView = def },
    registerMessageAction(def) { registered.action = def },
    watchState: () => () => {},
    openPanel(id, gameId) { registered.opened = [id, gameId] },
    async callHost(name, payload) {
      calls.push(name)
      if (name.endsWith('/config/get')) return { config: { comfyUrl: 'http://127.0.0.1:18188', loraEnabled: true, audioMode: 'full', seedMode: 'random', promptLanguage: 'en', provider: '', model: '' } }
      if (name.endsWith('/env/check')) return { comfy: { ok: true, version: '0.48.0', gpu: { name: 'RTX 5090', vramTotalGB: 31.4 } }, nodes: { missing: [] }, models: { missing: [{ folder: 'loras', name: 'turbo.safetensors', label: '加速 LoRA' }], lists: { diffusion_models: ['minimax_h3_fl2va_pruned_int8_convrot.safetensors'] } }, ffmpeg: { ok: true, path: 'ffmpeg' }, llm: { provider: 'deepseek', model: 'deepseek-chat' } }
      if (name === 'dsh-tavern-drawassistant/shot/turn-list') return { latestTurn: 9, turns: [{ turn: 3, markerCount: 10, hostBound: 10, preview: '开头' }, { turn: 4, markerCount: 1 }] }
      if (name === 'dsh-tavern-drawassistant/shot/load-turn') {
        assert.equal(payload.turn, 3)
        return { markerCount: 3, draft: { slots: ['s0', 's1', 's2'], shots: [{ slotId: 's0', shot: 'A', prompt: 'pa' }, { slotId: 's1', shot: 'B', prompt: 'pb' }, { slotId: 's2', shot: 'C', prompt: 'pc' }] }, drawings: { 0: { imageUrl: '/a' }, 1: { imageUrl: '/b' }, 2: { imageUrl: '/c' } } }
      }
      if (name.endsWith('/project/load')) {
        assert.equal(payload.storyboard.length, 3)
        assert.equal(payload.storyboard[1].prompt, 'pb')
        assert.equal(payload.storyboard[2].imageUrl, '/c')
        return { project: PROJECT, imageCount: 3, missingSlots: [] }
      }
      if (name.endsWith('/project/get')) return { project: PROJECT }
      if (name.endsWith('/turn-videos')) return { gameId: 'g1', turns: { 3: { turn: 3, final: { url: '/v/final.mp4', seconds: 12.3 }, segments: [], total: 3 }, 4: { turn: 4, final: null, segments: [{ index: 0, url: '/v/s0.mp4' }, { index: 1, url: '/v/s1.mp4' }], total: 4 } } }
      if (name.endsWith('/llm/catalog')) return { catalog: [] }
      throw new Error(`unexpected ${name}`)
    },
  }
  plugin.apply({ tavernUi, effect() {} })
  assert.equal(registered.panel.id, 'videodirector')
  assert.equal(registered.turnView.placement, 'after')
  assert.equal(registered.action.id, 'videodirector-open-turn')

  const empty = renderToStaticMarkup(registered.panel.render({ gameId: '' }))
  assert.ok(empty.includes('请先打开一局游戏'))

  const controller = sandbox.window.__videodirector.controller
  await controller.mount('g1')
  await new Promise(r => setTimeout(r, 20))
  const before = renderToStaticMarkup(registered.panel.render({ gameId: 'g1' }))
  assert.ok(before.includes('视频导演台'))
  assert.ok(before.includes('RTX 5090'))
  assert.ok(before.includes('缺模型 1'))
  assert.ok(before.includes('models/loras/turbo.safetensors'))
  assert.ok(before.includes('第 3 轮 · 10 图位'), 'turn picker lists floors with >=2 markers')
  assert.ok(!before.includes('第 4 轮 · 1 图位'))

  await controller.loadTurn(3)
  controller.toggleSettings()
  await new Promise(r => setTimeout(r, 20))
  const html = renderToStaticMarkup(registered.panel.render({ gameId: 'g1' }))
  for (const text of ['① 补写缺的提示词', '② 生成未完成的片段', '③ 拼接成片', '■ 停止生成', '片段有更新，可重新拼接', '采样中 2/4', 'ComfyUI 出错：OOM', '图 3 → 收尾', '已生成', '生成中', '失败', 'ComfyUI 地址', '加速 LoRA', '保存设置', '/v/final.mp4']) {
    assert.ok(html.includes(text), `panel should contain ${text}`)
  }

  await controller.loadTurnVideos('g1', true)
  const finalView = renderToStaticMarkup(registered.turnView.render({ gameId: 'g1', turn: 3, settled: true }))
  assert.ok(finalView.includes('第 3 轮剧情视频 · 12.3s'))
  assert.ok(finalView.includes('src="/v/final.mp4"'))
  const playlist = renderToStaticMarkup(registered.turnView.render({ gameId: 'g1', turn: 4, settled: true }))
  assert.ok(playlist.includes('视频片段 1/2'))
  assert.ok(playlist.includes('src="/v/s0.mp4"'))
  assert.equal(renderToStaticMarkup(registered.turnView.render({ gameId: 'g1', turn: 5, settled: true })), '')
  assert.equal(renderToStaticMarkup(registered.turnView.render({ gameId: 'g1', turn: 3, settled: false })), '')

  const result = await registered.action.run({ gameId: 'g1', turn: 3 })
  assert.match(result.notice, /第 3 轮/)
  assert.deepEqual(registered.opened, ['videodirector', 'g1'])
  controller.dispose()
  void React
})
