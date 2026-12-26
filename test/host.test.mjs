import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyHostPlugin } from '../src/host/create-host-plugin.mjs'
import { createFfmpeg } from '../src/host/ffmpeg.mjs'

const FFMPEG = ['G:\\DSH-Tavern\\tools\\ffmpeg\\bin\\ffmpeg.exe', 'ffmpeg'].find(bin => {
  try { return spawnSync(bin, ['-version'], { windowsHide: true }).status === 0 } catch { return false }
})

function png(width, height) {
  const buf = Buffer.alloc(33)
  buf.writeUInt32BE(0x89504e47, 0)
  buf.writeUInt32BE(0x0d0a1a0a, 4)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'latin1')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function waitFor(fn, timeoutMs = 20000) {
  const started = Date.now()
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await sleep(60)
  }
}

test('host end-to-end: load storyboard → AI prompts → ComfyUI queue → ffmpeg concat → floor player + Range route', { skip: !FFMPEG && 'ffmpeg not available' }, async () => {
  const base = process.env.VD_TEST_TMP || fileURLToPath(new URL('../.test-tmp/', import.meta.url))
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'vd-test-'))
  try {
    const imageDir = join(root, 'images')
    const outputDir = join(root, 'out')
    mkdirSync(imageDir, { recursive: true })
    for (let i = 1; i <= 3; i += 1) writeFileSync(join(imageDir, `floor005_slot${i}_img_t${i}.png`), png(832, 1216))
    writeFileSync(join(root, 'tavern-settings.json'), JSON.stringify({ promptOverrides: { 'system-append': 'HOST APPEND' } }))
    const sample = join(root, 'sample.mp4')
    const gen = spawnSync(FFMPEG, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=size=256x384:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sample], { windowsHide: true })
    assert.equal(gen.status, 0, String(gen.stderr))

    const text = ['甲走进房间。', 'image###img###', '她回头看他。“你来了。”', 'image###img###', '两人相拥。', 'image###img###', '窗外下起了雨。'].join('\n')
    let pluginData = null
    const handlers = new Map()
    const published = []
    let routeHandler = null
    const llmRequests = []
    const ctx = {
      logger: { info() {}, warn() {} },
      inject(_deps, cb) {
        cb({
          llm: {
            async *stream(req) {
              llmRequests.push(req)
              const n = (req.messages[0].content[0].text.match(/<clip id=/g) || []).length
              const out = Array.from({ length: n }, (_, i) => ({ id: i + 1, duration: 6, prompt: `Cinematic shot ${i + 1}. Timeline: [0s-3s] she turns, [3s-6s] he steps closer. Audio: rain.` }))
              yield { type: 'text-delta', text: JSON.stringify(out) }
              yield { type: 'finish', finishReason: 'stop' }
            },
          },
        })
      },
      effect(fn) { const r = fn(); return r },
      webServer: { register(def) { routeHandler = def; return () => {} } },
      tavern: {
        async readPluginData() { return pluginData },
        async savePluginData({ data }) { pluginData = structuredClone(data) },
        handle(name, fn) { handlers.set(name, fn) },
        async getTurn({ turn }) { return turn === 5 ? { turn: 5, textVersion: 'v1', rawText: text, text } : null },
        async publishState(payload) { published.push(payload) },
        async taskModels() { return { background: { provider: 'deepseek', model: 'deepseek-chat' }, catalog: [] } },
      },
    }
    const submitted = []
    const fakeComfy = {
      base: () => 'http://fake',
      async systemStats() { return { system: { comfyui_version: '0.48.0' }, devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 5090 : cudaMallocAsync', vram_total: 34e9, vram_free: 30e9 }] } },
      async nodeExists() { return true },
      async listModels() { return [] },
      async uploadImage(_buf, name) { return `dsh-videodirector/${name}` },
      async submit(workflow) { submitted.push(workflow); return `p${submitted.length}` },
      async history() { return null },
      async queueState() { return { running: [], pending: [] } },
      async cancel() {},
      watchProgress() { return () => {} },
      async waitForVideo(id, { signal }) {
        await sleep(40)
        if (signal?.aborted) throw new Error('已停止')
        return { filename: `${id}.mp4`, subfolder: 'dsh-videodirector', type: 'output', metadata: { width: 256, height: 384, frame_count: 24, duration: 1 } }
      },
      async download(_file, target) { mkdirSync(join(target, '..'), { recursive: true }); copyFileSync(sample, target); return target },
    }
    const ffmpeg = createFfmpeg({ getConfig: () => ({ ffmpegPath: FFMPEG }), dataRoot: root })
    await applyHostPlugin(ctx, { comfy: fakeComfy, ffmpeg, dataRoot: root })
    const call = (method, payload = {}) => handlers.get(`dsh-tavern-videodirector/${method}`)(payload)

    await call('config/set', { config: { outputDir, imageRoots: [imageDir], minSeconds: 5, maxSeconds: 8 } })
    const env = await call('env/check', { gameId: 'g1' })
    assert.equal(env.comfy.ok, true)
    assert.equal(env.comfy.gpu.name, 'NVIDIA GeForce RTX 5090')
    assert.equal(env.ffmpeg.ok, true)
    assert.equal(env.llm.model, 'deepseek-chat')

    const url = i => `/dsh-tavern-drawassistant/abc/folder-file?dir=${encodeURIComponent(imageDir)}&name=${encodeURIComponent(`floor005_slot${i}_img_t${i}.png`)}`
    const storyboard = [1, 2, 3].map(i => ({ slot: i - 1, title: `镜头${i}`, prompt: `keyframe ${i} description`, imageUrl: url(i) }))
    storyboard.push({ slot: 3, title: '外部图', imageUrl: '/dsh-tavern-drawassistant/abc/folder-file?dir=C%3A%5CWindows&name=evil.png' })
    const loaded = await call('project/load', { gameId: 'g1', turn: 5, storyboard })
    assert.equal(loaded.imageCount, 3)
    assert.deepEqual(loaded.missingSlots, [3], 'images outside imageRoots are rejected')
    assert.equal(loaded.project.segments.length, 3)
    assert.ok(loaded.project.segments[0].text.includes('回头'))

    await call('project/prompts', { gameId: 'g1', turn: 5 })
    const prompted = await waitFor(async () => {
      const { project } = await call('project/get', { gameId: 'g1', turn: 5 })
      return !project.promptJob?.running && project.totals.prompted === 3 ? project : null
    })
    assert.equal(prompted.segments[0].duration, 6)
    assert.ok(llmRequests[0].system.includes('HOST APPEND'), 'inherits the tavern system append')

    const run = await call('queue/run', { gameId: 'g1', turn: 5 })
    assert.equal(run.added, 3)
    const done = await waitFor(async () => {
      const { project } = await call('project/get', { gameId: 'g1', turn: 5 })
      return project.totals.done === 3 ? project : null
    })
    assert.equal(submitted.length, 3)
    assert.equal(submitted[0][40].inputs.length, 158, '6s -> 144 frames -> snapped up to 158 (17k+5)')
    assert.equal(submitted[0][40].inputs.width, 768)
    assert.equal(submitted[0][40].inputs.height, 1120)
    assert.ok(submitted[0][30] && submitted[0][32], 'pair clip uses first and last frame')
    assert.ok(submitted[2][30] && !submitted[2][32], 'tail clip uses only the first frame')
    for (const seg of done.segments) assert.ok(existsSync(join(outputDir, seg.video.file)))

    const again = await call('queue/run', { gameId: 'g1', turn: 5 }).catch(e => e)
    assert.match(String(again.message), /没有需要生成的片段/)

    await call('project/concat', { gameId: 'g1', turn: 5 })
    const finalProject = await waitFor(async () => {
      const { project } = await call('project/get', { gameId: 'g1', turn: 5 })
      return !project.concatJob?.running && (project.final || project.concatJob?.error) ? project : null
    }, 60000)
    assert.equal(finalProject.concatJob?.error || '', '')
    assert.ok(finalProject.final.withAudio)
    assert.equal(finalProject.final.stale, false)
    const probe = spawnSync(FFMPEG, ['-hide_banner', '-i', join(outputDir, finalProject.final.file)], { windowsHide: true, encoding: 'utf8' })
    const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe.stderr)
    const seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
    assert.ok(seconds > 2.8 && seconds < 3.1, `final duration ${seconds}`)

    const videos = await call('turn-videos', { gameId: 'g1' })
    assert.ok(videos.turns[5].final.url.includes('/video?f='))
    assert.equal(videos.turns[5].segments.length, 3)

    // Range 请求：用真实 http 服务器走一遍路由（GET 流式 + 越界路径拒绝）
    const rel = new URL(videos.turns[5].final.url, 'http://x').searchParams.get('f')
    const server = createServer((req, res) => { void routeHandler.handler(req, res) })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    try {
      const routePath = new URL(videos.turns[5].final.url, 'http://x').pathname.replace(/\/video$/, '')
      const origin = `http://127.0.0.1:${server.address().port}${routePath}`
      const ranged = await fetch(`${origin}/video?f=${encodeURIComponent(rel)}`, { headers: { range: 'bytes=0-99' } })
      assert.equal(ranged.status, 206)
      assert.equal(ranged.headers.get('content-type'), 'video/mp4')
      assert.equal((await ranged.arrayBuffer()).byteLength, 100)
      const full = await fetch(`${origin}/video?f=${encodeURIComponent(rel)}`)
      assert.equal(full.status, 200)
      assert.ok((await full.arrayBuffer()).byteLength > 1000)
      const bad = await fetch(`${origin}/video?f=${encodeURIComponent('../../secret.mp4')}`)
      assert.equal(bad.status, 400)
      const other = await fetch(`${origin}/nope`)
      assert.equal(other.status, 404)
    } finally {
      await new Promise(r => server.close(r))
    }

    // 修改提示词 → 片段标记过期（成片仍对应现有视频）；停止可撤回排队；重生片段后成片标记需重新拼接
    const segId = finalProject.segments[1].id
    const edited = await call('project/segment', { gameId: 'g1', turn: 5, segmentId: segId, patch: { prompt: 'A new prompt for the middle clip, slow orbit.' } })
    assert.equal(edited.project.segments[1].stale, true)
    assert.equal(edited.project.final.stale, false)
    const queued = await call('queue/run', { gameId: 'g1', turn: 5, segmentIds: [finalProject.segments[0].id, segId], force: true })
    assert.equal(queued.added, 2)
    await call('queue/stop', { gameId: 'g1', turn: 5 })
    const stopped = await waitFor(async () => {
      const { project } = await call('project/get', { gameId: 'g1', turn: 5 })
      return project.segments.every(s => s.status !== 'running' && s.status !== 'queued') ? project : null
    })
    assert.ok(stopped.segments.every(s => s.video), 'stopping keeps existing videos')
    await call('queue/run', { gameId: 'g1', turn: 5, segmentIds: [segId], force: true })
    const regenerated = await waitFor(async () => {
      const { project } = await call('project/get', { gameId: 'g1', turn: 5 })
      const seg = project.segments.find(s => s.id === segId)
      return seg.status === 'done' && !seg.stale ? project : null
    })
    assert.equal(regenerated.final.stale, true, 'final needs re-concat after a segment is regenerated')
    assert.ok(published.some(p => p.name === 'videodirector-final'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
