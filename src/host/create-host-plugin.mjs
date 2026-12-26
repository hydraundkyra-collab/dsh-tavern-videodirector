// 视频导演台宿主装配：持久化、ComfyUI、ffmpeg、视频服务与 HTTP 路由
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_ID, PLUGIN_VERSION } from '../rules/constants.mjs'
import { createComfyClient } from './comfy-client.mjs'
import { createFfmpeg } from './ffmpeg.mjs'
import { registerHttpRoutes } from './http-routes.mjs'
import { createPersistence, loadDoc } from './store.mjs'
import { createVideoService } from './video-service.mjs'

// 插件目录 = <data>/plugins/<id>，数据根 = <data>
const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DATA_ROOT = (() => {
  const lexical = resolve(PLUGIN_DIR, '..', '..')
  try { return realpathSync.native(lexical) } catch { return lexical }
})()

export async function applyHostPlugin(ctx, options = {}) {
  const logger = ctx.logger
  const doc = await loadDoc(ctx, logger)
  const persistence = createPersistence(ctx, doc, logger)
  const deps = { llm: null }
  ctx.inject?.(['llm'], scoped => { deps.llm = scoped.llm })
  const getConfig = () => doc.config
  const dataRoot = options.dataRoot || DATA_ROOT
  const comfy = options.comfy || createComfyClient({ getConfig, logger })
  const ffmpeg = options.ffmpeg || createFfmpeg({ getConfig, dataRoot, logger })
  const service = createVideoService({ ctx, doc, deps, persistence, comfy, ffmpeg, dataRoot, logger })

  ctx.effect(() => () => { service.stopAll(); void persistence.dispose() }, 'videodirector: flush plugin data')

  const handle = (method, fn) => ctx.tavern.handle(`${PLUGIN_ID}/${method}`, async payload => {
    try {
      return await fn(payload || {})
    } catch (error) {
      logger?.warn?.(`videodirector: ${method} 失败：${error?.message ?? error}`)
      throw error
    }
  })
  service.registerHandlers(handle)
  registerHttpRoutes({ ctx, doc })
  void service.recoverInterrupted().catch(() => {})
  logger?.info?.(`videodirector v${PLUGIN_VERSION}: 宿主服务已启动`)
  return { doc, service }
}
