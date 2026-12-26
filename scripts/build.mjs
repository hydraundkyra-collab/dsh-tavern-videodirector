#!/usr/bin/env node
// 零外部依赖构建与架构守护脚本：
// 1. 静态扫描 src/** 强制校验 UI / 规则(Rules) / AI / 桥接(Bridge) / 宿主(Host) 依赖边界，杜绝层间耦合；
// 2. 将 src/client/entry.mjs 及其引用的纯 ESM 子模块打包为 DSH Web __ModuleLoader__ 单文件 client.js；
// 3. 使用 node:vm 进行语法与工厂导出契约校验。
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_ROOT = join(ROOT, 'src')
const CLIENT_ENTRY = join(SRC_ROOT, 'client', 'entry.mjs')
const CLIENT_OUT = join(ROOT, 'client.js')
const PLUGIN_ID = 'dsh-tavern-videodirector'

const toPosix = p => p.split(sep).join('/')
const normalizeLf = text => text.replace(/\r\n?/g, '\n')

async function listMjsFiles(dir) {
  const out = []
  let entries = []
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await listMjsFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full)
  }
  return out.sort()
}

const IMPORT_RE = /^\s*import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]\s*;?\s*$/gm

function parseImports(source) {
  const imports = []
  let match
  IMPORT_RE.lastIndex = 0
  while ((match = IMPORT_RE.exec(source))) {
    imports.push({ raw: match[0], clause: (match[1] || '').trim(), specifier: match[2].trim() })
  }
  return imports
}

/**
 * 机械化架构边界校验：保证 UI、规则、AI、宿主、浏览器桥接各层单向依赖、互不耦合。
 */
export async function verifyArchitectureBoundaries() {
  const files = await listMjsFiles(SRC_ROOT)
  const violations = []

  for (const file of files) {
    const rel = toPosix(relative(SRC_ROOT, file))
    const raw = normalizeLf(await readFile(file, 'utf8'))
    // 剥离单行/多行注释后再扫关键字，避免注释说明误触规则
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const imports = parseImports(codeOnly)
    const layer = rel.split('/')[0] // 'rules' | 'ai' | 'host' | 'client'
    const subLayer = rel.split('/')[1] || ''

    for (const imp of imports) {
      if (!imp.specifier.startsWith('.')) {
        if (layer === 'rules' || (layer === 'client')) {
          violations.push(`${rel}: 禁止引入外部或 Node 专属包 "${imp.specifier}"`)
        }
        if (layer === 'ai' && imp.specifier.startsWith('node:')) {
          violations.push(`${rel}: AI 纯逻辑层禁止依赖 Node IO 模块 "${imp.specifier}"`)
        }
        continue
      }
      const targetFull = resolve(dirname(file), imp.specifier)
      const targetRel = toPosix(relative(SRC_ROOT, targetFull))
      const targetLayer = targetRel.split('/')[0]
      const targetSub = targetRel.split('/')[1] || ''

      if (layer === 'rules' && targetLayer !== 'rules') {
        violations.push(`${rel}: 规则层(rules)只能依赖 rules 内部，禁止反向依赖 ${targetRel}`)
      }
      if (layer === 'ai' && targetLayer !== 'ai' && targetLayer !== 'rules') {
        violations.push(`${rel}: AI 层只能依赖 rules 或 ai，禁止依赖 ${targetRel}`)
      }
      if (layer === 'host' && targetLayer === 'client') {
        violations.push(`${rel}: 宿主层(host)禁止依赖前端模块 ${targetRel}`)
      }
      if (layer === 'client') {
        if (targetLayer !== 'client' && targetLayer !== 'rules') {
          violations.push(`${rel}: 前端层(client)只能共享 rules 纯规则，禁止直接引入 ${targetRel}`)
        }
        if (subLayer === 'ui' && targetLayer === 'client' && targetSub === 'bridge') {
          violations.push(`${rel}: UI 组件层(client/ui)禁止直接耦合底层桥接模块 ${targetRel}，必须通过 state/controller 交互`)
        }
        if (subLayer === 'bridge' && targetLayer === 'client' && targetSub === 'ui') {
          violations.push(`${rel}: 桥接层(client/bridge)禁止反向依赖 UI 组件 ${targetRel}`)
        }
      }
    }

    if (layer === 'rules' || layer === 'ai') {
      if (/\b(?:document|window|MutationObserver|indexedDB)\b/.test(codeOnly)) {
        violations.push(`${rel}: ${layer} 层必须保持环境无关纯逻辑，禁止访问浏览器 DOM/BOM 全局对象`)
      }
    }
    if (layer === 'client' && subLayer === 'ui') {
      if (/\b(?:MutationObserver|indexedDB|XMLHttpRequest)\b/.test(codeOnly) || /\bfetch\s*\(/.test(codeOnly) || /\bcallHost\s*\(/.test(codeOnly)) {
        violations.push(`${rel}: UI 层必须保持纯视图声明，禁止直接发起 fetch / callHost / DOM 观察器 / IndexedDB 操作`)
      }
    }
  }

  if (violations.length) {
    throw new Error(`架构分层耦合检查未通过（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)
  }
  return { checkedFiles: files.length }
}

/**
 * 将单个 ESM 模块源码转换为 __define(id, (__exports, __import, __hostRequire) => { ... }) 形态。
 */
function transformEsmModule(source, fileFull) {
  let code = normalizeLf(source)
  const dir = dirname(fileFull)

  // 1. 转换 import 语句
  code = code.replace(IMPORT_RE, (_full, clauseRaw, specifier) => {
    const targetId = toPosix(relative(ROOT, resolve(dir, specifier)))
    const clause = (clauseRaw || '').trim()
    if (!clause) return `__import(${JSON.stringify(targetId)});\n`
    if (clause.startsWith('* as ')) {
      const ns = clause.slice(5).trim()
      return `const ${ns} = __import(${JSON.stringify(targetId)});\n`
    }
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const mapped = clause.slice(1, -1).replace(/\bas\b/g, ':')
      return `const { ${mapped} } = __import(${JSON.stringify(targetId)});\n`
    }
    if (clause.includes(',')) {
      const braceAt = clause.indexOf('{')
      const defName = clause.slice(0, braceAt).replace(/,$/, '').trim()
      const named = clause.slice(braceAt + 1, clause.lastIndexOf('}')).replace(/\bas\b/g, ':')
      return `const __m_${defName} = __import(${JSON.stringify(targetId)}); const ${defName} = __m_${defName}.default; const { ${named} } = __m_${defName};\n`
    }
    return `const ${clause} = __import(${JSON.stringify(targetId)}).default;\n`
  })

  const exportedBindings = []

  // 2. 转换 export async function / export function / export class
  code = code.replace(/^\s*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, (_m, asyncKw, name) => {
    exportedBindings.push({ local: name, exported: name })
    return `${asyncKw || ''}function ${name}`
  })
  code = code.replace(/^\s*export\s+class\s+([A-Za-z_$][\w$]*)/gm, (_m, name) => {
    exportedBindings.push({ local: name, exported: name })
    return `class ${name}`
  })

  // 3. 转换 export const / let / var
  code = code.replace(/^\s*export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (_m, kind, name) => {
    exportedBindings.push({ local: name, exported: name })
    return `${kind} ${name}`
  })

  // 4. 转换 export { a, b as c }
  code = code.replace(/^\s*export\s*\{([^}]+)\}\s*;?\s*$/gm, (_m, list) => {
    for (const part of list.split(',')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const [local, exported] = trimmed.split(/\s+as\s+/).map(s => s.trim())
      exportedBindings.push({ local, exported: exported || local })
    }
    return ''
  })

  // 5. 转换 export default
  code = code.replace(/^\s*export\s+default\s+/gm, '__exports.default = ')

  const getters = exportedBindings
    .map(({ local, exported }) => `  Object.defineProperty(__exports, ${JSON.stringify(exported)}, { enumerable: true, get: () => ${local} });`)
    .join('\n')

  return `${code.trimEnd()}\n${getters ? `\n${getters}\n` : ''}`
}

async function collectClientModules(entryFile) {
  const ordered = []
  const state = new Map() // id -> 'visiting' | 'done'
  const sources = new Map()

  async function visit(fileFull, chain = []) {
    const id = toPosix(relative(ROOT, fileFull))
    const current = state.get(id)
    if (current === 'done') return
    if (current === 'visiting') {
      throw new Error(`检测到循环依赖：${[...chain, id].join(' -> ')}`)
    }
    state.set(id, 'visiting')
    const raw = normalizeLf(await readFile(fileFull, 'utf8'))
    sources.set(id, { fileFull, raw })
    for (const imp of parseImports(raw)) {
      if (!imp.specifier.startsWith('.')) {
        throw new Error(`${id}: 客户端打包不支持非相对导入 "${imp.specifier}"（宿主外部依赖请通过 __hostRequire 获取）`)
      }
      const nextFull = resolve(dirname(fileFull), imp.specifier)
      await visit(nextFull, [...chain, id])
    }
    state.set(id, 'done')
    ordered.push(id)
  }

  await visit(entryFile)
  return { ordered, sources }
}

export async function buildClientBundle({ check = false } = {}) {
  const boundary = await verifyArchitectureBoundaries()
  const { ordered, sources } = await collectClientModules(CLIENT_ENTRY)
  const entryId = toPosix(relative(ROOT, CLIENT_ENTRY))

  const moduleBlocks = ordered.map(id => {
    const { fileFull, raw } = sources.get(id)
    const transformed = transformEsmModule(raw, fileFull)
    const indented = transformed.split('\n').map(line => line ? `      ${line}` : '').join('\n')
    return [
      `    // --- module: ${id} ---`,
      `    __define(${JSON.stringify(id)}, function(__exports, __import, __hostRequire) {`,
      indented,
      '    });',
    ].join('\n')
  })

  const output = [
    '// Generated by scripts/build.mjs — 请编辑 src/client/** 或 src/rules/** 后运行 `node scripts/build.mjs` 重新生成。',
    'window.__ModuleLoader__.load({',
    `  id: ${JSON.stringify(PLUGIN_ID)},`,
    '  factory: function createVideoDirectorClient(require) {',
    '    const __registry = Object.create(null);',
    '    const __cache = Object.create(null);',
    '    function __define(id, init) { __registry[id] = init; }',
    '    function __import(id) {',
    '      if (__cache[id]) return __cache[id];',
    '      const init = __registry[id];',
    '      if (!init) throw new Error("[videodirector] Missing bundled module: " + id);',
    '      const exportsObj = Object.create(null);',
    '      __cache[id] = exportsObj;',
    '      init(exportsObj, __import, require);',
    '      return exportsObj;',
    '    }',
    '',
    moduleBlocks.join('\n\n'),
    '',
    `    const __entry = __import(${JSON.stringify(entryId)});`,
    '    return typeof __entry.createClientPlugin === "function" ? __entry.createClientPlugin(require) : __entry.default;',
    '  },',
    '});',
    '',
  ].join('\n')

  // 语法与运行时工厂契约自检
  new vm.Script(output, { filename: `${PLUGIN_ID}/client.js` })
  let capturedSpec = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) { capturedSpec = spec },
      },
    },
    globalThis: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
  }
  sandbox.globalThis = sandbox.window
  vm.runInNewContext(output, sandbox, { filename: `${PLUGIN_ID}/client.js` })
  if (!capturedSpec || capturedSpec.id !== PLUGIN_ID || typeof capturedSpec.factory !== 'function') {
    throw new Error('构建产物契约校验失败：未正确注册 window.__ModuleLoader__.load')
  }
  const fakeReact = { createElement: () => null, Fragment: Symbol('Fragment'), useState: v => [v, () => {}], useEffect: () => {} }
  const instance = capturedSpec.factory(name => (name === 'react' ? fakeReact : {}))
  if (!instance || instance.name !== PLUGIN_ID || typeof instance.apply !== 'function' || !Array.isArray(instance.inject) || !instance.inject.includes('tavernUi')) {
    throw new Error('构建产物契约校验失败：factory 返回值不满足 { name, inject: ["tavernUi"], apply }')
  }

  let existing = ''
  try { existing = normalizeLf(await readFile(CLIENT_OUT, 'utf8')) } catch {}
  if (existing === output) {
    return { changed: false, modules: ordered.length, checkedFiles: boundary.checkedFiles, bytes: Buffer.byteLength(output, 'utf8') }
  }
  if (check) {
    throw new Error('client.js 与 src/** 源码不一致，请运行 `node scripts/build.mjs`')
  }
  const tmp = `${CLIENT_OUT}.tmp-${process.pid}`
  try {
    await writeFile(tmp, output, 'utf8')
    await rename(tmp, CLIENT_OUT)
  } finally {
    await rm(tmp, { force: true })
  }
  return { changed: true, modules: ordered.length, checkedFiles: boundary.checkedFiles, bytes: Buffer.byteLength(output, 'utf8') }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  buildClientBundle({ check })
    .then(res => {
      console.log(`[build] ok (changed=${res.changed}, clientModules=${res.modules}, verifiedSrcFiles=${res.checkedFiles}, bytes=${res.bytes})`)
    })
    .catch(err => {
      console.error(`[build] failed:\n${err?.stack || err?.message || err}`)
      process.exitCode = 1
    })
}
