// 视频导演台宿主：ffmpeg 定位与无缝拼接（相邻片段首尾帧相同，拼接时去掉后一段的第 1 帧）
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

function run(bin, args, { timeoutMs = 10 * 60 * 1000, signal } = {}) {
  return new Promise((resolvePromise, reject) => {
    let stderr = ''
    let stdout = ''
    const child = spawn(bin, args, { windowsHide: true })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('ffmpeg 超时')) }, timeoutMs)
    const onAbort = () => { child.kill('SIGKILL') }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-20000) })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-20000) })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      if (signal?.aborted) return reject(new Error('已停止'))
      resolvePromise({ code, stdout, stderr })
    })
  })
}

export function createFfmpeg({ getConfig, dataRoot, logger }) {
  let cached = { key: '', path: '', version: '' }

  function candidates() {
    const config = getConfig()
    const list = []
    if (config.ffmpegPath) list.push(config.ffmpegPath)
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    // 酒馆根目录下的 tools/ffmpeg（数据根 = <酒馆根>/data/data，服务工作目录 = <酒馆根>/app）
    if (dataRoot) list.push(resolve(dataRoot, '..', '..', 'tools', 'ffmpeg', 'bin', exe))
    list.push(resolve(process.cwd(), '..', 'tools', 'ffmpeg', 'bin', exe))
    list.push('ffmpeg')
    return [...new Set(list)]
  }

  async function locate(force = false) {
    const list = candidates()
    const key = list.join('|')
    if (!force && cached.key === key && cached.path) return cached
    for (const bin of list) {
      if (bin !== 'ffmpeg' && !existsSync(bin)) continue
      try {
        const { code, stdout, stderr } = await run(bin, ['-hide_banner', '-version'], { timeoutMs: 15000 })
        if (code === 0) {
          cached = { key, path: bin, version: String(stdout || stderr).split(/\r?\n/)[0].slice(0, 120) }
          return cached
        }
      } catch { /* try next */ }
    }
    cached = { key, path: '', version: '' }
    return cached
  }

  async function hasAudio(bin, file) {
    const { stderr } = await run(bin, ['-hide_banner', '-i', file], { timeoutMs: 30000 }).catch(() => ({ stderr: '' }))
    return /Stream #\d+:\d+.*Audio:/.test(stderr)
  }

  /**
   * @param {object} p
   * @param {string[]} p.files      按顺序排列的片段绝对路径
   * @param {string} p.output       成片绝对路径
   * @param {number} p.width
   * @param {number} p.height
   * @param {number} p.fps
   * @param {boolean} p.keepAudio
   * @param {boolean[]} p.trimFirst 每段是否去掉第 1 帧（与上一段尾帧重复）
   */
  async function concat({ files, output, width, height, fps = 24, keepAudio = true, trimFirst = [], signal }) {
    const { path: bin } = await locate()
    if (!bin) throw new Error('找不到 ffmpeg：请在设置里填写 ffmpeg.exe 路径')
    if (!files.length) throw new Error('没有可拼接的片段')
    let withAudio = keepAudio
    if (withAudio) {
      for (const file of files) {
        if (!(await hasAudio(bin, file))) { withAudio = false; break }
      }
    }
    const W = Math.max(32, Math.round(width / 2) * 2)
    const H = Math.max(32, Math.round(height / 2) * 2)
    const args = ['-hide_banner', '-y']
    for (const file of files) args.push('-i', file)
    const filters = []
    const pads = []
    files.forEach((_, i) => {
      const trim = trimFirst[i] ? 'trim=start_frame=1,' : ''
      filters.push(`[${i}:v]${trim}setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[v${i}]`)
      if (withAudio) {
        const atrim = trimFirst[i] ? `atrim=start=${(1 / fps).toFixed(5)},` : ''
        filters.push(`[${i}:a]${atrim}asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${i}]`)
        pads.push(`[v${i}][a${i}]`)
      } else {
        pads.push(`[v${i}]`)
      }
    })
    filters.push(`${pads.join('')}concat=n=${files.length}:v=1:a=${withAudio ? 1 : 0}${withAudio ? '[v][a]' : '[v]'}`)
    args.push('-filter_complex', filters.join(';'), '-map', '[v]')
    if (withAudio) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k')
    else args.push('-an')
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart')
    await mkdir(dirname(output), { recursive: true })
    const tmp = join(dirname(output), `.tmp-${Date.now().toString(36)}.mp4`)
    args.push(tmp)
    try {
      const { code, stderr } = await run(bin, args, { timeoutMs: 30 * 60 * 1000, signal })
      if (code !== 0) {
        logger?.warn?.(`videodirector: ffmpeg 失败：${stderr.slice(-1500)}`)
        throw new Error(`ffmpeg 拼接失败：${stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300)}`)
      }
      await rename(tmp, output)
    } finally {
      await rm(tmp, { force: true })
    }
    return { output, withAudio }
  }

  return { locate, concat }
}
