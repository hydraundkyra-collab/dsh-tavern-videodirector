import test from 'node:test'
import assert from 'node:assert/strict'
import plugin, { apply, inject, name } from '../index.mjs'

test('host entry: apply resolves to undefined (Cordis treats a return value as the dispose effect)', async () => {
  assert.equal(name, 'dsh-tavern-videodirector')
  assert.deepEqual(inject, ['tavern', 'webServer'])
  assert.equal(plugin.apply, apply)
  const effects = []
  const ctx = {
    logger: { info() {}, warn() {} },
    inject() {},
    effect(fn) { const disposer = fn(); assert.equal(typeof disposer, 'function', 'every effect must return a disposer'); effects.push(disposer) },
    webServer: { register() { return () => {} } },
    tavern: { async readPluginData() { return null }, async savePluginData() {}, handle() {} },
  }
  const result = await apply(ctx)
  assert.equal(result, undefined)
  assert.ok(effects.length >= 2)
  for (const dispose of effects) dispose()
})
