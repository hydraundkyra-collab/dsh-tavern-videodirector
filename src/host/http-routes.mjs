// 视频导演台宿主：HTTP 路由（只读输出目录里的视频，支持 Range 拖动进度条）
import { createReadStream, statSync } from 'node:fs'
import { PLUGIN_ID } from '../rules/constants.mjs'
import { fromRelative, resolveOutputDir } from './media.mjs'

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export function registerHttpRoutes({ ctx, doc }) {
  const base = `/${PLUGIN_ID}/${doc.routeBase}`
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: base,
    async handler(req, res) {
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const rest = url.pathname.slice(base.length).replace(/^\//, '')
        if (rest !== 'video' || (req.method !== 'GET' && req.method !== 'HEAD')) { sendJson(res, 404, { error: 'not found' }); return }
        const rel = url.searchParams.get('f') || ''
        if (!/\.(mp4|webm|mov)$/i.test(rel)) throw new Error('非法文件')
        const full = fromRelative(resolveOutputDir(doc.config), rel)
        if (!full) throw new Error('非法路径')
        let info
        try { info = statSync(full) } catch { sendJson(res, 404, { error: 'not found' }); return }
        if (!info.isFile()) { sendJson(res, 404, { error: 'not found' }); return }
        const type = /\.webm$/i.test(full) ? 'video/webm' : /\.mov$/i.test(full) ? 'video/quicktime' : 'video/mp4'
        const etag = `"${info.size.toString(16)}-${Math.round(info.mtimeMs).toString(16)}"`
        const common = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600', etag, 'last-modified': info.mtime.toUTCString() }
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
        if (range && (range[1] || range[2])) {
          let start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]))
          let end = range[1] && range[2] ? Number(range[2]) : info.size - 1
          end = Math.min(end, info.size - 1)
          if (!(start <= end) || start >= info.size) {
            res.writeHead(416, { 'content-range': `bytes */${info.size}` })
            res.end()
            return
          }
          res.writeHead(206, { ...common, 'content-range': `bytes ${start}-${end}/${info.size}`, 'content-length': end - start + 1 })
          if (req.method === 'HEAD') { res.end(); return }
          createReadStream(full, { start, end }).pipe(res)
          return
        }
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, common); res.end(); return }
        res.writeHead(200, { ...common, 'content-length': info.size })
        if (req.method === 'HEAD') { res.end(); return }
        createReadStream(full).pipe(res)
      } catch (error) {
        if (!res.headersSent) sendJson(res, 400, { error: String(error?.message ?? error) })
        else res.destroy()
      }
    },
  }), 'videodirector: routes')
}
