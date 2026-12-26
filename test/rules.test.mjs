import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../src/rules/config.mjs'
import { cleanProse, framesForSeconds, isVideoStale, markerSpans, mergeSegments, planSegments, segmentFingerprint, suggestSeconds, videoDims } from '../src/rules/segments.mjs'
import { buildH3Workflow, requiredModels } from '../src/rules/workflow.mjs'
import { buildDirectorInstruction, buildDirectorSystem, parseDirectorReply } from '../src/ai/director.mjs'

const TEXT = [
  '<story_plot>开场一句。',
  'image###img###',
  '她走到窗边，看着外面的雨。“你来了。”',
  'image###a long prompt for slot two###',
  '### *啪嗒……*',
  '他推门进来，两人对视。',
  'image###third###',
  '结尾的余韵。',
  '<story_after_format>在场：甲、乙</story_after_format></story_plot>',
].join('\n')

const board = n => Array.from({ length: n }, (_, slot) => ({
  slot,
  title: `镜头 ${slot + 1}`,
  prompt: `prompt ${slot + 1}`,
  image: { dir: 'G:\\img', name: `floor001_slot${slot + 1}_img_x${slot}.png`, width: 832, height: 1216, url: `/u/${slot}` },
}))

test('markerSpans finds every image### marker in order', () => {
  const spans = markerSpans(TEXT)
  assert.equal(spans.length, 3)
  assert.deepEqual(spans.map(s => s.prompt), ['img', 'a long prompt for slot two', 'third'])
})

test('cleanProse strips markers, meta blocks, tags and markdown decoration', () => {
  const clean = cleanProse(TEXT)
  assert.ok(!clean.includes('image###'))
  assert.ok(!clean.includes('在场'))
  assert.ok(!clean.includes('<'))
  assert.ok(clean.includes('啪嗒'))
  assert.ok(!clean.includes('###'))
})

test('framesForSeconds snaps to the H3 17k+5 grid like the official template', () => {
  assert.equal(framesForSeconds(5), 124)
  assert.equal(framesForSeconds(2), 56)
  for (const s of [3, 4, 6, 7, 8, 9, 10, 12, 15]) {
    const f = framesForSeconds(s)
    assert.equal((f - 5) % 17, 0, `${s}s -> ${f}`)
    assert.ok(f >= s * 24)
  }
})

test('videoDims keeps 768 short edge, multiples of 32 and the 768x1344 area cap', () => {
  assert.deepEqual(videoDims(832, 1216, 768), { width: 768, height: 1120 })
  assert.deepEqual(videoDims(1344, 768, 768), { width: 1344, height: 768 })
  const tall = videoDims(720, 1600, 768)
  assert.ok(tall.width * tall.height <= 768 * 1344)
  assert.equal(tall.width % 32, 0)
  assert.equal(tall.height % 32, 0)
})

test('planSegments pairs neighbouring images, takes prose between markers and adds a tail', () => {
  const segs = planSegments({ storyboard: board(3), rawText: TEXT, config: normalizeConfig({}) })
  assert.equal(segs.length, 3)
  assert.deepEqual(segs.map(s => s.kind), ['pair', 'pair', 'tail'])
  assert.ok(segs[0].text.includes('窗边'))
  assert.ok(!segs[0].text.includes('推门'))
  assert.ok(segs[1].text.includes('推门'))
  assert.ok(segs[2].text.includes('余韵'))
  assert.equal(segs[2].last, null)
  assert.equal(segs[0].first.url, '/u/0')
  const head = planSegments({ storyboard: board(3), rawText: TEXT, config: normalizeConfig({ includeHead: true, includeTail: false }) })
  assert.deepEqual(head.map(s => s.kind), ['head', 'pair', 'pair'])
  assert.ok(head[0].text.includes('开场'))
})

test('planSegments skips slots without local images and bridges the gap', () => {
  const items = board(3)
  delete items[1].image
  const segs = planSegments({ storyboard: items, rawText: TEXT, config: normalizeConfig({ includeTail: false }) })
  assert.equal(segs.length, 1)
  assert.equal(segs[0].fromSlot, 0)
  assert.equal(segs[0].toSlot, 2)
  assert.ok(segs[0].text.includes('窗边') && segs[0].text.includes('推门'))
})

test('mergeSegments keeps prompts/videos for unchanged frame pairs and marks edited ones stale', () => {
  const planned = planSegments({ storyboard: board(3), rawText: TEXT, config: normalizeConfig({}) })
  const first = mergeSegments(planned, [])
  first[0].prompt = 'camera slowly pushes in'
  first[0].duration = 6
  first[0].video = { file: 'a.mp4', fingerprint: segmentFingerprint(first[0]) }
  const again = mergeSegments(planned, first)
  assert.equal(again[0].prompt, 'camera slowly pushes in')
  assert.equal(again[0].status, 'done')
  assert.equal(isVideoStale(again[0]), false)
  again[0].prompt = 'changed'
  assert.equal(isVideoStale(again[0]), true)
  assert.equal(again[1].prompt, '')
})

test('suggestSeconds stays within range', () => {
  assert.equal(suggestSeconds('', 5, 10), 5)
  assert.equal(suggestSeconds('字'.repeat(2000), 5, 10), 10)
})

test('buildH3Workflow mirrors the official template graph', () => {
  const config = normalizeConfig({})
  const wf = buildH3Workflow({ config, prompt: 'p', width: 768, height: 1120, length: 124, firstImage: 'dsh-videodirector/a.png', lastImage: 'dsh-videodirector/b.png', seed: 7, filenamePrefix: 'x/y' })
  assert.equal(wf[40].class_type, 'MiniMaxH3ImageToVideo')
  assert.deepEqual(wf[40].inputs.first_frame, ['31', 0])
  assert.deepEqual(wf[40].inputs.last_frame, ['33', 0])
  assert.equal(wf[52].inputs.steps, config.loraSteps)
  assert.deepEqual(wf[53].inputs.model, ['21', 0])
  assert.equal(wf[63].inputs['format.codec'], 'h264')
  assert.equal(wf[22].inputs.type, 'minimax')
  const noLora = buildH3Workflow({ config: normalizeConfig({ loraEnabled: false }), prompt: 'p', width: 768, height: 1120, length: 124, firstImage: 'a.png', lastImage: null, seed: 1 })
  assert.equal(noLora[21], undefined)
  assert.equal(noLora[52].inputs.steps, 20)
  assert.equal(noLora[40].inputs.last_frame, undefined)
  for (const node of Object.values(noLora)) {
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value)) assert.ok(noLora[value[0]], `dangling link ${value[0]}`)
    }
  }
  assert.equal(requiredModels(config).length, 5)
})

test('director prompt building and reply parsing', () => {
  const config = normalizeConfig({ styleNotes: '暖色调' })
  const segs = planSegments({ storyboard: board(3), rawText: TEXT, config })
  const system = buildDirectorSystem(config, { hostSystemAppend: 'HOST' })
  assert.ok(system.startsWith('<system_append>\nHOST'))
  assert.ok(system.includes('暖色调'))
  const instruction = buildDirectorInstruction({ segments: segs, config })
  assert.ok(instruction.includes('<clip id="3" kind="tail"'))
  assert.ok(instruction.includes('keyframe_B>none'))
  const reply = '```json\n[{"id":2,"duration":99,"prompt":"second clip prompt long enough"},{"id":1,"duration":3,"prompt":"first clip prompt long enough",},]\n```'
  const parsed = parseDirectorReply(reply, 2, config)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].id, 2)
  assert.equal(parsed[0].duration, 10)
  assert.equal(parsed[1].duration, 5)
})
