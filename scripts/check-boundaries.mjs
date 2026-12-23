/**
 * Monorepo 架构边界与依赖完整度自动门禁脚本（供 `pnpm check:boundaries` 与 CI 调用）。
 * 检查范围：
 * 1. 子包间与第三方依赖隔离（`@starry/type-solver` 零框架依赖、`@starry/node-canvas/core` 零 Vue 依赖）；
 * 2. `@starry/node-canvas/core` 零浏览器 DOM 符号依赖；
 * 3. `apps/studio` 内部单向分层（`math`/`adapters`/`graph`/`gpu` 不得反向依赖 `editor`/`components`）；
 * 4. 全仓 `.ts` / `.vue` 相对导入解析完整性与 Tarjan 强连通分量零循环依赖检查。
 */

import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

/** 子包级禁止导入规则：保证通用内核子包零领域耦合与零反向依赖。 */
const importChecks = [
  {
    dir: 'packages/type-solver/src',
    forbidden: ['@starry/node-canvas', '@starry/studio', 'three', 'vue'],
  },
  {
    dir: 'packages/node-canvas/src',
    forbidden: ['@starry/type-solver', '@starry/studio', 'three'],
  },
  {
    dir: 'packages/node-canvas/src/core',
    forbidden: ['vue'],
  },
  {
    dir: 'packages/mcp-server/src',
    forbidden: ['@starry/type-solver', '@starry/node-canvas', '@starry/studio', 'three', 'vue'],
  },
]

/** Studio 应用内部分层单向依赖规则：底层数学、适配器、节点图与 GPU 层严禁反向依赖编辑器或界面层。 */
const layerChecks = [
  {
    dir: 'apps/studio/src/math',
    forbiddenTargets: [
      'apps/studio/src/graph',
      'apps/studio/src/gpu',
      'apps/studio/src/editor',
      'apps/studio/src/components',
      'apps/studio/src/showcase',
    ],
  },
  {
    dir: 'apps/studio/src/adapters',
    forbiddenTargets: [
      'apps/studio/src/editor',
      'apps/studio/src/components',
    ],
  },
  {
    dir: 'apps/studio/src/graph',
    forbiddenTargets: [
      'apps/studio/src/gpu',
      'apps/studio/src/editor',
      'apps/studio/src/components',
      'apps/studio/src/showcase',
    ],
  },
  {
    dir: 'apps/studio/src/gpu',
    forbiddenTargets: [
      'apps/studio/src/editor',
      'apps/studio/src/components',
    ],
  },
  {
    dir: 'apps/studio/src/editor/mcp',
    forbiddenTargets: [
      'apps/studio/src/showcase',
    ],
  },
]

/** 纳入相对导入图与循环依赖检查的源码根目录。 */
const SOURCE_ROOTS = [
  'packages/type-solver/src',
  'packages/node-canvas/src',
  'packages/mcp-server/src',
  'apps/studio/src',
]

/** 递归遍历目录收集所有文件路径。 */
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

function toPosixRel(filePath) {
  return path.relative(ROOT, path.resolve(ROOT, filePath)).replace(/\\/g, '/')
}

/** 从 Vue 单文件组件中提取全部 `<script>` 块内容；普通 TS/JS 文件原样返回。 */
function extractScriptText(filePath, content) {
  if (!filePath.endsWith('.vue')) return content
  let out = ''
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
  let match
  while ((match = scriptRe.exec(content))) {
    out += `${match[1]}\n`
  }
  return out
}

/** 剥离块注释与单行注释（保留字符串中的协议斜杠如 `http://`），避免注释文本触发误报。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

/** 提取源码中的全部静态 `import`/`export ... from` 与动态 `import()` 路径说明符。 */
function collectSpecifiers(source) {
  const cleaned = stripComments(source)
  const specs = []
  const staticRe = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  let match
  while ((match = staticRe.exec(cleaned))) {
    specs.push(match[1])
  }
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  while ((match = dynamicRe.exec(cleaned))) {
    specs.push(match[1])
  }
  return specs
}

/** 按 TypeScript/Vite 约定将相对导入路径解析为仓库内的具体源文件（支持 NodeNext `.js` -> `.ts` 映射）。 */
function resolveRelativeImport(fromAbs, spec) {
  const base = path.resolve(path.dirname(fromAbs), spec)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.mts`,
    `${base}.vue`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
  ]
  if (spec.endsWith('.js')) {
    const stem = base.slice(0, -3)
    candidates.push(`${stem}.ts`, `${stem}.mts`, `${stem}.tsx`)
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return toPosixRel(candidate)
    }
  }
  return null
}

let failed = false

// 1. 子包级禁止导入检查
for (const { dir, forbidden } of importChecks) {
  for (const file of walk(dir)) {
    const text = stripComments(extractScriptText(file, fs.readFileSync(file, 'utf8')))
    for (const mod of forbidden) {
      const escaped = mod.replace('/', '\\/')
      const re = new RegExp(`(?:from|import)\\s*['"]${escaped}(?:['"/])`)
      if (re.test(text)) {
        console.error(`Boundary violation in ${toPosixRel(file)}: forbidden import "${mod}"`)
        failed = true
      }
    }
  }
}

// 2. 无头核心模块 DOM 符号隔离检查
const domForbiddenInCore = [
  /\bdocument\b/,
  /\bwindow\b/,
  /\bHTMLCanvasElement\b/,
  /\bCanvasRenderingContext2D\b/,
  /\bCanvasImageSource\b/,
]

for (const file of walk('packages/node-canvas/src/core')) {
  const text = fs.readFileSync(file, 'utf8')
  for (const re of domForbiddenInCore) {
    if (re.test(text)) {
      console.error(`Boundary violation in ${toPosixRel(file)}: forbidden DOM symbol matching ${re}`)
      failed = true
    }
  }
}

// 2b. MCP 共享协议契约（供浏览器 Studio 与 Node MCP Server 共用）严禁引入 Node / DOM / 第三方依赖
const mcpProtocolPath = path.resolve(ROOT, 'packages/mcp-server/src/protocol.ts')
if (fs.existsSync(mcpProtocolPath)) {
  const protoSpecs = collectSpecifiers(fs.readFileSync(mcpProtocolPath, 'utf8'))
  if (protoSpecs.length > 0) {
    console.error(
      `Boundary violation in packages/mcp-server/src/protocol.ts: protocol must be zero-dependency, found imports: ${protoSpecs.join(', ')}`,
    )
    failed = true
  }
}

// 3. 构建全仓相对导入邻接表，同时拦截断链导入
const allFiles = SOURCE_ROOTS.flatMap((root) =>
  walk(root).filter((f) => /\.(?:ts|mts|vue)$/.test(f)),
)
const adjacency = new Map()

for (const file of allFiles) {
  const rel = toPosixRel(file)
  const abs = path.resolve(ROOT, file)
  const script = extractScriptText(file, fs.readFileSync(abs, 'utf8'))
  const deps = new Set()
  for (const spec of collectSpecifiers(script)) {
    if (!spec.startsWith('.')) continue
    if (spec.endsWith('.css')) continue
    const target = resolveRelativeImport(abs, spec)
    if (!target) {
      console.error(`Unresolved relative import in ${rel}: "${spec}"`)
      failed = true
      continue
    }
    deps.add(target)
  }
  adjacency.set(rel, [...deps])
}

// 4. Studio 内部分层单向依赖检查
for (const { dir, forbiddenTargets } of layerChecks) {
  const prefix = `${dir}/`
  for (const [from, deps] of adjacency) {
    if (!from.startsWith(prefix)) continue
    for (const to of deps) {
      for (const bad of forbiddenTargets) {
        if (to === bad || to.startsWith(`${bad}/`)) {
          console.error(`Layer violation: ${from} -> ${to} (${dir} must not depend on ${bad})`)
          failed = true
        }
      }
    }
  }
}

// 5. 全仓 Tarjan 强连通分量（SCC）零循环依赖门禁
let index = 0
const indices = new Map()
const lowlink = new Map()
const onStack = new Set()
const stack = []
const cycles = []

function strongConnect(node) {
  indices.set(node, index)
  lowlink.set(node, index)
  index += 1
  stack.push(node)
  onStack.add(node)

  for (const next of adjacency.get(node) ?? []) {
    if (!adjacency.has(next)) continue
    if (!indices.has(next)) {
      strongConnect(next)
      lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(next)))
    } else if (onStack.has(next)) {
      lowlink.set(node, Math.min(lowlink.get(node), indices.get(next)))
    }
  }

  if (lowlink.get(node) === indices.get(node)) {
    const scc = []
    while (true) {
      const member = stack.pop()
      onStack.delete(member)
      scc.push(member)
      if (member === node) break
    }
    const selfLoop = scc.length === 1 && (adjacency.get(node) ?? []).includes(node)
    if (scc.length > 1 || selfLoop) {
      cycles.push(scc.reverse())
    }
  }
}

for (const node of adjacency.keys()) {
  if (!indices.has(node)) strongConnect(node)
}

for (const scc of cycles) {
  console.error(`Circular dependency detected: ${scc.join(' -> ')} -> ${scc[0]}`)
  failed = true
}

if (failed) process.exit(1)
console.log(`Boundary & dependency check passed (${adjacency.size} modules, 0 cycles).`)
