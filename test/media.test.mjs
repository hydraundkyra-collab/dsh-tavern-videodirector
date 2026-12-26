import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/rules/config.mjs'
import { fromRelative, resolveImageRef, resolveOutputDir } from '../src/host/media.mjs'

const url = (dir, name) => `/dsh-tavern-drawassistant/x/folder-file?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`

test('portable defaults: ComfyUI on 8188, output dir in the user Videos folder, any drawassistant image dir accepted', () => {
  const config = normalizeConfig({})
  assert.equal(config.comfyUrl, 'http://127.0.0.1:8188')
  assert.equal(config.outputDir, '')
  assert.deepEqual(config.imageRoots, [])
  assert.equal(resolveOutputDir(config), join(homedir(), 'Videos', 'DSH-VideoDirector'))
  assert.equal(resolveOutputDir({ outputDir: 'D:\\clips' }), 'D:\\clips')
  assert.ok(resolveImageRef(url('D:\\any\\images', 'floor001_slot1_img_a.png'), config.imageRoots))
  assert.equal(resolveImageRef(url('D:\\any\\images', 'secrets.txt'), config.imageRoots), null, 'only image file names')
  assert.equal(resolveImageRef(url('D:\\any\\images', '..\\x.png'), config.imageRoots), null, 'no path separators in names')
  assert.equal(resolveImageRef('/other/route?dir=D%3A%5C&name=a.png', config.imageRoots), null, 'only folder-file URLs')
})

test('an explicit image whitelist still restricts directories; saved configs keep their values', () => {
  const config = normalizeConfig({ imageRoots: ['G:\\DSH-tavern-DrawAssistant-image'], outputDir: 'G:\\DSH-tavern-VideoDirector', comfyUrl: 'http://127.0.0.1:18188/' })
  assert.equal(config.comfyUrl, 'http://127.0.0.1:18188')
  assert.ok(resolveImageRef(url('G:\\DSH-tavern-DrawAssistant-image', 'a.png'), config.imageRoots))
  assert.ok(resolveImageRef(url('G:\\DSH-tavern-DrawAssistant-image\\drawassistant-recovered', 'a.png'), config.imageRoots))
  assert.equal(resolveImageRef(url('C:\\Windows', 'a.png'), config.imageRoots), null)
  assert.equal(fromRelative(resolveOutputDir(config), '../escape.mp4'), null)
})
