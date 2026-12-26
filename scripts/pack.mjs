#!/usr/bin/env node
// 打包脚本：校验 client.js 与源码同步、跑测试，然后生成可在「插件管理 → 上传 ZIP」安装的插件包
// 用法：node scripts/pack.mjs [--skip-tests] [--out <目录>]
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const args = process.argv.slice(2)
const outDir = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(ROOT, 'dist'))

function run(cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit', windowsHide: true })
  if (res.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} 失败`)
}

run(process.execPath, ['scripts/build.mjs', '--check'])
if (!args.includes('--skip-tests')) run(process.execPath, ['--test', '--test-force-exit', ...readdirSync(join(ROOT, 'test')).filter(f => f.endsWith('.test.mjs')).map(f => `test/${f}`)])

// 只打包运行需要的文件：package.json 的 files 字段 + package.json 本身
const include = new Set(['package.json', ...(pkg.files || [])])
const files = []
function walk(abs) {
  const st = statSync(abs)
  if (st.isDirectory()) {
    for (const name of readdirSync(abs).sort()) walk(join(abs, name))
  } else if (st.isFile()) {
    files.push(relative(ROOT, abs).split(sep).join('/'))
  }
}
for (const entry of include) {
  try { walk(join(ROOT, entry)) } catch { /* 可选文件不存在时跳过 */ }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
const crc32 = buf => {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, day }
}

const prefix = `${pkg.name}/`
const locals = []
const centrals = []
let offset = 0
const { time, day } = dosTime(new Date())
for (const rel of files) {
  const data = readFileSync(join(ROOT, rel))
  const deflated = zlib.deflateRawSync(data, { level: 9 })
  const useDeflate = deflated.length < data.length
  const body = useDeflate ? deflated : data
  const name = Buffer.from(prefix + rel, 'utf8')
  const crc = crc32(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6)
  local.writeUInt16LE(useDeflate ? 8 : 0, 8)
  local.writeUInt16LE(time, 10)
  local.writeUInt16LE(day, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  locals.push(local, name, body)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0x0800, 8)
  central.writeUInt16LE(useDeflate ? 8 : 0, 10)
  central.writeUInt16LE(time, 12)
  central.writeUInt16LE(day, 14)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(name.length, 28)
  central.writeUInt32LE(offset, 42)
  centrals.push(central, name)
  offset += local.length + name.length + body.length
}
const centralSize = centrals.reduce((sum, b) => sum + b.length, 0)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(files.length, 8)
end.writeUInt16LE(files.length, 10)
end.writeUInt32LE(centralSize, 12)
end.writeUInt32LE(offset, 16)

mkdirSync(outDir, { recursive: true })
const target = join(outDir, `${pkg.name}-${pkg.version}.zip`)
writeFileSync(target, Buffer.concat([...locals, ...centrals, end]))
console.log(`[pack] ${target}（${files.length} 个文件，${Math.round(statSync(target).size / 1024)} KB）`)
