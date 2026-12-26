// 视频导演台宿主：插件数据持久化（readPluginData / savePluginData，防抖落盘）
import { randomUUID } from 'node:crypto'
import { normalizeConfig } from '../rules/config.mjs'

export function emptyDoc() {
  return { schemaVersion: 1, routeBase: '', config: normalizeConfig({}), projects: {} }
}

export async function loadDoc(ctx, logger) {
  let stored = null
  let readFailed = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      stored = await ctx.tavern.readPluginData()
      readFailed = false
      break
    } catch (error) {
      readFailed = true
      logger?.warn?.(`videodirector: 读取插件数据失败（第 ${attempt + 1} 次）：${error?.message ?? error}`)
    }
  }
  const doc = { ...emptyDoc(), ...(stored && typeof stored === 'object' ? stored : {}) }
  doc.config = normalizeConfig(doc.config)
  doc.projects = doc.projects && typeof doc.projects === 'object' ? doc.projects : {}
  doc.routeBase = typeof doc.routeBase === 'string' && doc.routeBase ? doc.routeBase : randomUUID().replace(/-/g, '').slice(0, 16)
  if (readFailed) doc.readOnly = true
  return doc
}

export function createPersistence(ctx, doc, logger, delayMs = 600) {
  let timer = null
  let dirty = false
  let chain = Promise.resolve()

  const write = async () => {
    if (!dirty || doc.readOnly === true) return
    dirty = false
    const { readOnly, ...data } = doc
    try {
      await ctx.tavern.savePluginData({ data })
    } catch (error) {
      dirty = true
      logger?.warn?.(`videodirector: 保存插件数据失败：${error?.message ?? error}`)
    }
  }

  const flushNow = () => {
    if (timer) { clearTimeout(timer); timer = null }
    chain = chain.then(write, write)
    return chain
  }

  const save = () => {
    dirty = true
    if (timer) return
    timer = setTimeout(() => { timer = null; void flushNow() }, delayMs)
    timer.unref?.()
  }

  return { save, flushNow, dispose: () => flushNow() }
}

export const projectKey = (gameId, turn) => `${gameId}|${Number(turn)}`
