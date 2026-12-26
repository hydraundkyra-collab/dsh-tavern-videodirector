// 视频导演台宿主：ComfyUI HTTP / WebSocket 客户端（上传首尾帧、提交工作流、跟踪进度、下载成片）
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener?.('abort', () => { clearTimeout(timer); reject(signal.reason || new Error('已停止')) }, { once: true })
})

function formatNodeErrors(body) {
  const errors = body?.node_errors && typeof body.node_errors === 'object' ? body.node_errors : {}
  const parts = []
  for (const [nodeId, info] of Object.entries(errors)) {
    for (const err of info?.errors || []) {
      const detail = err?.details ? `（${String(err.details).slice(0, 200)}）` : ''
      parts.push(`节点 ${nodeId} ${info?.class_type || ''}: ${err?.message || err?.type || '错误'}${detail}`)
    }
  }
  const head = body?.error?.message || body?.error || ''
  return [head, ...parts].filter(Boolean).join('；') || 'ComfyUI 拒绝了工作流'
}

export function createComfyClient({ getConfig, logger }) {
  const base = () => String(getConfig().comfyUrl || '').replace(/\/+$/, '')

  async function request(path, { method = 'GET', body, headers, timeoutMs = 20000, signal } = {}) {
    const url = `${base()}${path}`
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let res
    try {
      res = await fetch(url, { method, body, headers, signal: combined })
    } catch (error) {
      if (signal?.aborted) throw signal.reason || new Error('已停止')
      throw new Error(`连不上 ComfyUI（${base()}）：${error?.cause?.code || error?.message || error}`)
    }
    return res
  }

  async function json(path, options) {
    const res = await request(path, options)
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }
    if (!res.ok) {
      const err = new Error(data ? formatNodeErrors(data) : `ComfyUI ${path} 返回 ${res.status}`)
      err.status = res.status
      err.body = data
      throw err
    }
    return data
  }

  async function systemStats() {
    return await json('/system_stats', { timeoutMs: 8000 })
  }

  async function nodeExists(name) {
    try {
      const data = await json(`/object_info/${encodeURIComponent(name)}`, { timeoutMs: 15000 })
      return Boolean(data && data[name])
    } catch {
      return false
    }
  }

  async function listModels(folder) {
    try {
      const data = await json(`/models/${encodeURIComponent(folder)}`, { timeoutMs: 15000 })
      return Array.isArray(data) ? data.map(String) : []
    } catch {
      return []
    }
  }

  async function uploadImage(buffer, filename, subfolder = 'dsh-videodirector', mime = 'image/png') {
    const form = new FormData()
    form.append('image', new Blob([buffer], { type: mime }), filename)
    form.append('subfolder', subfolder)
    form.append('type', 'input')
    form.append('overwrite', 'true')
    const data = await json('/upload/image', { method: 'POST', body: form, timeoutMs: 120000 })
    const name = String(data?.name || filename)
    const sub = String(data?.subfolder ?? subfolder)
    return sub ? `${sub}/${name}` : name
  }

  async function submit(workflow, clientId) {
    const data = await json('/prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      timeoutMs: 60000,
    })
    if (!data?.prompt_id) throw new Error(formatNodeErrors(data))
    if (data.node_errors && Object.keys(data.node_errors).length) throw new Error(formatNodeErrors(data))
    return String(data.prompt_id)
  }

  async function history(promptId) {
    const data = await json(`/history/${encodeURIComponent(promptId)}`, { timeoutMs: 20000 })
    return data?.[promptId] || null
  }

  async function queueState() {
    const data = await json('/queue', { timeoutMs: 15000 })
    const ids = list => (Array.isArray(list) ? list.map(item => String(item?.[1] ?? '')) : [])
    return { running: ids(data?.queue_running), pending: ids(data?.queue_pending) }
  }

  async function cancel(promptId) {
    try { await json('/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delete: [promptId] }) }) } catch { /* ignore */ }
    try {
      const q = await queueState()
      if (q.running.includes(promptId)) {
        await json('/interrupt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt_id: promptId }) })
      }
    } catch { /* ignore */ }
  }

  /** 订阅 ComfyUI WebSocket 的采样进度；运行环境没有 WebSocket 时静默降级为纯轮询。 */
  function watchProgress(clientId, onEvent) {
    if (typeof globalThis.WebSocket !== 'function') return () => {}
    let ws = null
    let closed = false
    try {
      ws = new globalThis.WebSocket(`${base().replace(/^http/i, 'ws')}/ws?clientId=${encodeURIComponent(clientId)}`)
      ws.onmessage = event => {
        if (typeof event.data !== 'string') return
        try {
          const msg = JSON.parse(event.data)
          if (msg && typeof msg === 'object') onEvent(msg)
        } catch { /* ignore */ }
      }
      ws.onerror = () => {}
    } catch (error) {
      logger?.warn?.(`videodirector: ComfyUI 进度通道不可用：${error?.message ?? error}`)
    }
    return () => {
      if (closed) return
      closed = true
      try { ws?.close() } catch { /* ignore */ }
    }
  }

  function historyError(item) {
    const messages = Array.isArray(item?.status?.messages) ? item.status.messages : []
    const hit = messages.find(m => m?.[0] === 'execution_error')?.[1]
    if (hit) return `${hit.node_type || '节点'} 出错：${String(hit.exception_message || '').trim().slice(0, 400)}`
    if (messages.some(m => m?.[0] === 'execution_interrupted')) return 'ComfyUI 任务被中断'
    return 'ComfyUI 任务失败'
  }

  /** 轮询直到任务结束，返回第一个视频输出 { filename, subfolder, type, metadata }。 */
  async function waitForVideo(promptId, { signal, timeoutMs, onWaiting } = {}) {
    const started = Date.now()
    let lastQueueCheck = 0
    for (;;) {
      if (signal?.aborted) throw signal.reason || new Error('已停止')
      if (Date.now() - started > timeoutMs) throw new Error(`等待 ComfyUI 超过 ${Math.round(timeoutMs / 60000)} 分钟仍未完成`)
      const item = await history(promptId).catch(() => null)
      if (item) {
        const status = item.status || {}
        if (status.status_str === 'error') throw new Error(historyError(item))
        if (status.completed || status.status_str === 'success') {
          for (const output of Object.values(item.outputs || {})) {
            const files = [...(output?.images || []), ...(output?.videos || []), ...(output?.gifs || [])]
            const video = files.find(f => /\.(mp4|webm|mov|mkv)$/i.test(String(f?.filename || '')))
            if (video) return video
          }
          throw new Error('ComfyUI 任务完成但没有找到视频输出')
        }
      }
      if (onWaiting && Date.now() - lastQueueCheck > 10000) {
        lastQueueCheck = Date.now()
        try {
          const q = await queueState()
          const pendingAt = q.pending.indexOf(promptId)
          onWaiting({ running: q.running.includes(promptId), ahead: pendingAt >= 0 ? pendingAt + q.running.length : 0, inQueue: pendingAt >= 0 || q.running.includes(promptId) })
        } catch { /* ignore */ }
      }
      await sleep(3000, signal)
    }
  }

  async function download(file, targetPath, signal) {
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' })
    const res = await request(`/view?${query}`, { timeoutMs: 10 * 60 * 1000, signal })
    if (!res.ok || !res.body) throw new Error(`下载视频失败（HTTP ${res.status}）`)
    await mkdir(dirname(targetPath), { recursive: true })
    const tmp = `${targetPath}.part`
    try {
      await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp))
      await rename(tmp, targetPath)
    } finally {
      await rm(tmp, { force: true })
    }
    return targetPath
  }

  return { base, systemStats, nodeExists, listModels, uploadImage, submit, history, queueState, cancel, watchProgress, waitForVideo, download }
}
