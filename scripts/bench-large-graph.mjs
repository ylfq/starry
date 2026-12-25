/**
 * 大规模节点图基准测试与测试存档生成脚本（500 / 1000 / 2000 / 5000 节点）。
 *
 * 用法：
 *   node scripts/bench-large-graph.mjs
 *   node scripts/bench-large-graph.mjs --emit 1000 bench-1000.starry.json
 */

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

const DEFAULT_COUNTS = [500, 1000, 2000, 5000]
const SCHEMA_VERSION = '0.2.0'

/**
 * 构造一个可被 Starry 严格校验器通过、结构清晰的分层网格状 DAG 着色器文档。
 * 布局为多条并行管线汇入最后一条混合链并连接到 `ramp -> standardMaterial -> materialOutput`。
 */
export function buildBenchmarkDocument(targetNodeCount) {
  const count = Math.max(8, Math.floor(targetNodeCount))
  const nodes = []
  const edges = []

  const cols = Math.max(8, Math.ceil(Math.sqrt(count)))
  const cellW = 290
  const cellH = 190

  // 基础输入节点：UV + Split
  nodes.push({ id: 'uv-1', kind: 'uv', x: 0, y: 0, params: {} })
  nodes.push({ id: 'split-1', kind: 'split', x: cellW, y: 0, params: {} })
  edges.push({ from: 'uv-1', to: 'split-1', input: 'vector' })

  // 中间标量运算网格（保留 3 个末尾节点：ramp / standardMaterial / materialOutput）
  const middleCount = count - 5
  const rowCount = Math.max(1, Math.ceil(middleCount / cols))
  const laneLastId = []

  let created = 0
  for (let row = 0; row < rowCount && created < middleCount; row++) {
    let prevId = 'split-1'
    let prevOut = row % 2 === 0 ? 'x' : 'y'
    for (let col = 0; col < cols && created < middleCount; col++) {
      const idx = created + 1
      const id = `op-${idx}`
      const x = (col + 2) * cellW
      const y = row * cellH
      if (col % 3 === 0) {
        nodes.push({
          id,
          kind: 'add',
          x,
          y,
          params: { a: 0, b: Number((0.05 + (idx % 13) * 0.01).toFixed(3)) },
        })
        edges.push({ from: prevId, ...(prevOut ? { output: prevOut } : {}), to: id, input: 'a' })
      } else if (col % 3 === 1) {
        nodes.push({
          id,
          kind: 'sin',
          x,
          y,
          params: { value: 0 },
        })
        edges.push({ from: prevId, ...(prevOut ? { output: prevOut } : {}), to: id, input: 'value' })
      } else {
        nodes.push({
          id,
          kind: 'product',
          x,
          y,
          params: { a: 1, b: 0.92 },
        })
        edges.push({ from: prevId, ...(prevOut ? { output: prevOut } : {}), to: id, input: 'a' })
      }
      prevId = id
      prevOut = undefined
      created++
    }
    laneLastId.push(prevId)
  }

  // 把首条主链接入输出，其余分支保留为真实可计算子图
  const tailX = (cols + 2) * cellW
  const finalSource = laneLastId[0] ?? 'split-1'
  const finalOut = laneLastId.length > 0 ? undefined : 'x'

  nodes.push({
    id: 'ramp-1',
    kind: 'ramp',
    x: tailX,
    y: 0,
    params: {
      factor: 0.5,
      shadow: '#14202b',
      mid: '#2d7c86',
      highlight: '#a6f4ff',
      contrast: 1.15,
    },
  })
  edges.push({ from: finalSource, ...(finalOut ? { output: finalOut } : {}), to: 'ramp-1', input: 'factor' })

  nodes.push({
    id: 'standardMaterial-1',
    kind: 'standardMaterial',
    x: tailX + cellW,
    y: 0,
    params: {
      baseColor: '#8899aa',
      metallic: 0.2,
      roughness: 0.4,
      normalScale: 1,
      bumpScale: 0.2,
      emissive: '#000000',
      emissiveIntensity: 0,
      ao: 1,
      envMapIntensity: 1,
      flatShading: false,
    },
  })
  edges.push({ from: 'ramp-1', to: 'standardMaterial-1', input: 'baseColor' })

  nodes.push({
    id: 'materialOutput-1',
    kind: 'materialOutput',
    x: tailX + cellW * 2,
    y: 0,
    params: {
      opacity: 1,
      alphaMode: 'opaque',
      alphaCutoff: 0.5,
      side: 'front',
      toneMapped: true,
      wireframe: false,
    },
  })
  edges.push({ from: 'standardMaterial-1', to: 'materialOutput-1', input: 'color' })

  return {
    version: SCHEMA_VERSION,
    mode: 'shader',
    name: `基准测试 ${nodes.length} 节点`,
    graph: { nodes, edges },
    frames: [],
  }
}

/** 模拟 1920×1080 视口在 1x 缩放下的节点与连线包围盒视口裁剪耗时。 */
function simulateViewportCull(doc, viewportW = 1920, viewportH = 1080, margin = 300) {
  const minX = -margin
  const minY = -margin
  const maxX = viewportW + margin
  const maxY = viewportH + margin

  const nodesById = new Map()
  let visibleNodes = 0
  for (const n of doc.graph.nodes) {
    nodesById.set(n.id, n)
    if (n.x + 210 >= minX && n.x <= maxX && n.y + 130 >= minY && n.y <= maxY) {
      visibleNodes++
    }
  }

  let visibleEdges = 0
  for (const e of doc.graph.edges) {
    const a = nodesById.get(e.from)
    const b = nodesById.get(e.to)
    if (!a || !b) continue
    const x1 = a.x + 210
    const y1 = a.y + 56
    const x2 = b.x
    const y2 = b.y + 82
    const eMinX = Math.min(x1, x2) - 150
    const eMaxX = Math.max(x1, x2) + 150
    const eMinY = Math.min(y1, y2)
    const eMaxY = Math.max(y1, y2)
    if (eMaxX >= minX && eMinX <= maxX && eMaxY >= minY && eMinY <= maxY) {
      visibleEdges++
    }
  }

  return { visibleNodes, visibleEdges }
}

const args = process.argv.slice(2)
const emitIdx = args.indexOf('--emit')
if (emitIdx !== -1) {
  const count = Number(args[emitIdx + 1] ?? 1000)
  const outPath = args[emitIdx + 2] || `bench-${count}.starry.json`
  const doc = buildBenchmarkDocument(count)
  const resolved = path.resolve(process.cwd(), outPath)
  fs.writeFileSync(resolved, JSON.stringify(doc, null, 2), 'utf8')
  console.log(`Generated ${doc.graph.nodes.length} nodes / ${doc.graph.edges.length} edges -> ${resolved}`)
  process.exit(0)
}

console.log('Starry Large-Graph Benchmark (500 / 1000 / 2000 / 5000 nodes)\n')
console.log('| Nodes | Edges | JSON Size | Build+JSON | Parse | Cull (1080p) | Visible Nodes / Wires |')
console.log('| ---: | ---: | ---: | ---: | ---: | ---: | ---: |')

for (const n of DEFAULT_COUNTS) {
  const t0 = performance.now()
  const doc = buildBenchmarkDocument(n)
  const raw = JSON.stringify(doc)
  const t1 = performance.now()
  const parsed = JSON.parse(raw)
  const t2 = performance.now()
  const cull = simulateViewportCull(parsed)
  const t3 = performance.now()

  const kb = (Buffer.byteLength(raw, 'utf8') / 1024).toFixed(1)
  console.log(
    `| ${doc.graph.nodes.length} | ${doc.graph.edges.length} | ${kb} KB | ${(t1 - t0).toFixed(2)} ms | ${(t2 - t1).toFixed(2)} ms | ${(t3 - t2).toFixed(2)} ms | ${cull.visibleNodes} / ${cull.visibleEdges} |`,
  )
}
