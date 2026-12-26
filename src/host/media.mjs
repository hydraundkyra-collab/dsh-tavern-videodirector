// 视频导演台宿主：本地图片定位（复用配图插件落盘目录）、图片尺寸读取、视频输出路径
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const IMAGE_NAME_RE = /^[^\\/:*?"<>|]{1,200}\.(png|jpe?g|webp)$/i

const norm = p => {
  const full = resolve(p)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

export function isInside(root, target) {
  const r = norm(root)
  const t = norm(target)
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep)
}

/**
 * 从配图插件返回的 imageUrl（/dsh-tavern-drawassistant/<base>/folder-file?dir=…&name=…）解析本地文件。
 * imageRoots 为空时接受配图助手给出的任意本地图片目录（仍只认 png/jpg/webp 文件名）；填了白名单则只接受白名单目录（含子目录）。
 */
export function resolveImageRef(imageUrl, imageRoots = []) {
  if (!imageUrl || typeof imageUrl !== 'string') return null
  let url
  try { url = new URL(imageUrl, 'http://localhost') } catch { return null }
  if (!/\/folder-file$/.test(url.pathname)) return null
  const dir = url.searchParams.get('dir') || ''
  const name = url.searchParams.get('name') || ''
  if (!dir || !IMAGE_NAME_RE.test(name) || !isAbsolute(dir)) return null
  const path = resolve(dir, name)
  if (!isInside(dir, path)) return null
  const roots = (Array.isArray(imageRoots) ? imageRoots : []).filter(Boolean)
  if (roots.length && !roots.some(root => isInside(root, path))) return null
  return { dir: resolve(dir), name, path }
}

export function readImageSize(buf) {
  if (!buf || buf.length < 30) return null
  // PNG
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mime: 'image/png' }
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let o = 2
    while (o + 9 < buf.length) {
      if (buf[o] !== 0xff) { o += 1; continue }
      const marker = buf[o + 1]
      const len = buf.readUInt16BE(o + 2)
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: buf.readUInt16BE(o + 5), width: buf.readUInt16BE(o + 7), mime: 'image/jpeg' }
      }
      o += 2 + len
    }
    return null
  }
  // WEBP
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = buf.toString('latin1', 12, 16)
    if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), mime: 'image/webp' }
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, mime: 'image/webp' }
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21)
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, mime: 'image/webp' }
    }
  }
  return null
}

export async function loadImageInfo(path) {
  const buf = await readFile(path)
  const size = readImageSize(buf) || { width: 0, height: 0, mime: 'image/png' }
  return { buf, ...size }
}

const safeSegment = text => String(text ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 48) || 'game'

/** 输出目录：设置里留空时用「用户视频文件夹/DSH-VideoDirector」。 */
export function resolveOutputDir(config) {
  const dir = String(config?.outputDir || '').trim()
  return dir ? resolve(dir) : join(homedir(), 'Videos', 'DSH-VideoDirector')
}

export function projectDir(outputDir, gameId, turn) {
  return join(outputDir, safeSegment(gameId), `turn${String(Number(turn) || 0).padStart(4, '0')}`)
}

export function toRelative(outputDir, file) {
  return relative(outputDir, file).split(sep).join('/')
}

export function fromRelative(outputDir, rel) {
  if (!rel || typeof rel !== 'string' || rel.includes('\0')) return null
  const full = resolve(outputDir, rel)
  if (!isInside(outputDir, full) || full === resolve(outputDir)) return null
  return full
}

export function fileExists(path) {
  try { return Boolean(path) && existsSync(path) } catch { return false }
}
