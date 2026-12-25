/**
 * 节点分布驱动的星座星河空间模型。
 * 严格遵循「仅真实节点成星」原则，不生成任何非节点假星；
 * 通过 O(N) PCA 计算节点空间主轴方向以引导星河微晶流沙走向，并将连线映射为有向星座直线。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
  type NodeRenderMeta,
} from '@starry/node-canvas'
import type { GNode, Graph, PortType } from '../../graph'
import {
  definitionOf,
  isInputAnchorKind,
  isOutputAnchorKind,
  nodeLabel,
  nodeSubtitle,
  outputsOf,
} from '../../graph'
import { portTypes } from '../../adapters/PortTypes'

/** 节点画布缩小到该倍率以下时，自动进入星图。 */
export const GALAXY_SWITCH_ZOOM = 0.16
/** 自动进入星图后，放大至该倍率时返回节点画布。回差避免在临界点反复切换。 */
export const GALAXY_EXIT_ZOOM = 0.165
/** 星河模式允许的最小缩放倍率（4%）。 */
export const GALAXY_MIN_ZOOM = 0.04
/** 用于计算恒星投影尺寸的参考倍率。 */
export const GALAXY_REF_ZOOM = 0.1
/** 三维深空视锥无缝平铺基准缩放（略低于 `GALAXY_MIN_ZOOM`，确保任意缩放下周期边界恒在屏幕外）。 */
export const BG_TILE_MIN_ZOOM = 0.036

/** 蓝白星光按端口类型区分内层色温和外晕。提示卡仍使用端口原色。 */
export const STAR_PALETTE = [
  { glow: '#9ce9ff', tint: '#48bcff' }, // f32
  { glow: '#b2fff6', tint: '#28d9e8' }, // vec2 / UV
  { glow: '#d7edff', tint: '#508aff' }, // vec3 / Color / Output
  { glow: '#e7dbff', tint: '#8d80ff' }, // vec4
  { glow: '#a8ccff', tint: '#4874ff' }, // int / ivec
  { glow: '#ddfff5', tint: '#62ddd4' }, // uint / uvec
  { glow: '#ffdeef', tint: '#bb88fc' }, // bool / bvec
  { glow: '#c9c4ff', tint: '#7861ff' }, // mat
  { glow: '#ebf5ff', tint: '#87b8ff' },
] as const

/** 远景收紧星芒以分开相邻节点，近景放缓增长以保留星轨的可见长度。 */
export function computeStarZoomScale(zoom: number): number {
  const ratio = Math.max(0.02, zoom) / GALAXY_REF_ZOOM
  // 远景按节点间距线性收紧，抑制密集星群的光晕叠加。近景只缓慢增大。
  return Math.max(0.4, Math.min(1.8, ratio * 0.76, Math.pow(ratio, 0.34)))
}

/** 单颗严格对应真实节点的恒星描述。 */
export interface GalaxyStar {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly subtitle: string
  readonly worldX: number
  readonly worldY: number
  readonly degree: number
  readonly magnitude: 0 | 1 | 2
  readonly role: 'input' | 'output' | 'normal'
  readonly paletteIdx: number
  readonly colorHex: string
  readonly spriteRadius: number
  readonly clearance: number
  readonly labelSide: -1 | 1
  readonly flowStage: number
  readonly phase: number
  readonly twinkleSpeed: number
}

/** 节点间真实连线对应的有向星座光轨（严格保持 `from` 上游输出端 -> `to` 下游输入端）。 */
export interface ConstellationLine {
  readonly fromIdx: number
  readonly toIdx: number
  readonly fromPalette: number
  readonly toPalette: number
  readonly fromStage: number
  readonly jitter: number
}

/** 星图的节点、去重连线、主轴方向和取景范围。 */
export interface GalaxyField {
  readonly stars: readonly GalaxyStar[]
  readonly lines: readonly ConstellationLine[]
  readonly bandAngle: number
  /** 以实际卡片中心计算的世界包围盒，供星河构图与快捷键取景共用。 */
  readonly bounds: { readonly cx: number; readonly cy: number; readonly width: number; readonly height: number }
}

function hashString(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function portTypeToPalette(type: PortType | undefined, kind: string): number {
  if (kind === 'materialOutput' || kind === 'mrtOutput' || kind === 'aggregateOutput') return 2
  switch (type) {
    case 'scalar':
      return 0
    case 'uv':
      return 1
    case 'color':
      return 2
    case 'vec4':
      return 3
    case 'int':
    case 'ivec2':
    case 'ivec3':
    case 'ivec4':
      return 4
    case 'uint':
    case 'uvec2':
    case 'uvec3':
    case 'uvec4':
      return 5
    case 'bool':
    case 'bvec2':
    case 'bvec3':
    case 'bvec4':
      return 6
    case 'mat2':
    case 'mat3':
    case 'mat4':
      return 7
    default:
      return 8
  }
}

/** 仅依据真实节点位置与连线拓扑构建纯净星座星河模型（O(N + E)，自动将中继点链折叠为单条星轨）。 */
export function buildGalaxyField(
  graph: Graph,
  metaById: ReadonlyMap<string, NodeRenderMeta>,
): GalaxyField {
  // 过滤中继点（reroute），把 A -> R1 -> ... -> B 的中继链折叠为直接星轨 A -> B
  const rerouteIds = new Set<string>()
  for (const node of graph.nodes) {
    if (node.kind === 'reroute') rerouteIds.add(node.id)
  }
  const nodes = rerouteIds.size > 0 ? graph.nodes.filter(n => !rerouteIds.has(n.id)) : graph.nodes

  let edges = graph.edges
  if (rerouteIds.size > 0) {
    const incomingToReroute = new Map<string, { from: string; output?: string | undefined }>()
    for (const e of graph.edges) {
      if (rerouteIds.has(e.to)) {
        incomingToReroute.set(e.to, { from: e.from, output: e.output })
      }
    }
    const resolveNonRerouteSource = (
      fromId: string,
      output?: string,
    ): { from: string; output?: string | undefined } | null => {
      let curId = fromId
      let curOut = output
      const visited = new Set<string>()
      while (rerouteIds.has(curId)) {
        if (visited.has(curId)) return null
        visited.add(curId)
        const up = incomingToReroute.get(curId)
        if (!up) return null
        curId = up.from
        curOut = up.output
      }
      return { from: curId, output: curOut }
    }
    const collapsed: typeof graph.edges = []
    for (const e of graph.edges) {
      if (rerouteIds.has(e.to)) continue
      const src = resolveNonRerouteSource(e.from, e.output)
      if (!src) continue
      collapsed.push({
        from: src.from,
        ...(src.output !== undefined ? { output: src.output } : {}),
        to: e.to,
        input: e.input,
      })
    }
    edges = collapsed
  }
  const n = nodes.length

  const degreeById = new Map<string, number>()
  const neighborDxById = new Map<string, number>()
  const posById = new Map<string, { x: number; y: number }>()
  for (let i = 0; i < n; i++) {
    const node: GNode = nodes[i]!
    const meta = metaById.get(node.id)
    const width = meta?.width ?? 200
    const height = cardHeightFromCounts(
      meta?.outputs.length ?? 0,
      meta?.inputs.length ?? 0,
      DEFAULT_LAYOUT_METRICS,
    )
    posById.set(node.id, { x: node.x + width * 0.5, y: node.y + height * 0.5 })
  }
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    degreeById.set(e.from, (degreeById.get(e.from) ?? 0) + 1)
    degreeById.set(e.to, (degreeById.get(e.to) ?? 0) + 1)
    const pf = posById.get(e.from)
    const pt = posById.get(e.to)
    if (pf && pt) {
      const dx = pt.x - pf.x
      neighborDxById.set(e.from, (neighborDxById.get(e.from) ?? 0) + dx)
      neighborDxById.set(e.to, (neighborDxById.get(e.to) ?? 0) - dx)
    }
  }

  const stars: GalaxyStar[] = new Array(n)
  const indexById = new Map<string, number>()
  for (let i = 0; i < n; i++) indexById.set(nodes[i]!.id, i)

  const outAdj: number[][] = Array.from({ length: n }, () => [])
  const inAdj: number[][] = Array.from({ length: n }, () => [])
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const u = indexById.get(e.from)
    const v = indexById.get(e.to)
    if (u === undefined || v === undefined || u === v) continue
    outAdj[u]!.push(v)
    inAdj[v]!.push(u)
  }

  const roles: ('input' | 'output' | 'normal')[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!
    roles[i] = isOutputAnchorKind(node.kind)
      ? 'output'
      : isInputAnchorKind(node.kind)
        ? 'input'
        : 'normal'
  }

  const fwd = new Float32Array(n)
  const maxPasses = Math.min(Math.max(1, n), 64)
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false
    for (let u = 0; u < n; u++) {
      const nextVal = fwd[u]! + 1
      for (const v of outAdj[u]!) {
        if (nextVal > fwd[v]!) {
          fwd[v] = nextVal
          changed = true
        }
      }
    }
    if (!changed) break
  }

  const bwd = new Float32Array(n)
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false
    for (let v = 0; v < n; v++) {
      const nextVal = bwd[v]! + 1
      for (const u of inAdj[v]!) {
        if (nextVal > bwd[u]!) {
          bwd[u] = nextVal
          changed = true
        }
      }
    }
    if (!changed) break
  }

  let maxFwd = 1
  let maxBwd = 1
  for (let i = 0; i < n; i++) {
    if (fwd[i]! > maxFwd) maxFwd = fwd[i]!
    if (bwd[i]! > maxBwd) maxBwd = bwd[i]!
  }

  const flowStages = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (roles[i] === 'input') flowStages[i] = 0
    else if (roles[i] === 'output') flowStages[i] = 1
    else if (outAdj[i]!.length === 0 && inAdj[i]!.length === 0) flowStages[i] = 0.5
    else flowStages[i] = 0.5 * (fwd[i]! / maxFwd + (1 - bwd[i]! / maxBwd))
  }

  let sumX = 0
  let sumY = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const node: GNode = nodes[i]!
    const center = posById.get(node.id)!
    sumX += center.x
    sumY += center.y
    minX = Math.min(minX, center.x)
    minY = Math.min(minY, center.y)
    maxX = Math.max(maxX, center.x)
    maxY = Math.max(maxY, center.y)

    const degree = degreeById.get(node.id) ?? 0
    const def = definitionOf(node.kind)
    const role = roles[i]!
    const magnitude: 0 | 1 | 2 = role !== 'normal' || degree >= 4 ? 0 : degree >= 2 ? 1 : 2
    const primaryOutType = outputsOf(node)[0]?.type
    const paletteIdx = portTypeToPalette(primaryOutType, node.kind)
    const h = hashString(node.id)
    const u1 = (h & 0xffff) / 65536
    const u2 = ((h >>> 16) & 0xffff) / 65536

    const spriteRadius =
      role === 'output'
        ? 46
        : role === 'input'
          ? 42
          : magnitude === 0
            ? 36 + Math.min(7, degree)
            : magnitude === 1
              ? 28 + degree * 1.3
              : 23 + degree * 1.4
    const clearance =
      role === 'output' ? 10 : role === 'input' ? 9 : magnitude === 0 ? 7.5 : magnitude === 1 ? 6 : 5
    const labelSide: -1 | 1 = (neighborDxById.get(node.id) ?? 0) > 24 ? -1 : 1

    stars[i] = {
      id: node.id,
      kind: node.kind,
      title: nodeLabel(node),
      subtitle: metaById.get(node.id)?.subtitle ?? nodeSubtitle(node),
      worldX: center.x,
      worldY: center.y,
      degree,
      magnitude,
      role,
      paletteIdx,
      colorHex: primaryOutType ? portTypes[primaryOutType].color : def.color,
      spriteRadius,
      clearance,
      labelSide,
      flowStage: flowStages[i]!,
      phase: u1 * Math.PI * 2,
      twinkleSpeed: 0.7 + u2 * 0.75,
    }
  }

  const lines: ConstellationLine[] = []
  const seenPair = new Set<string>()
  let globalFlowX = 0
  let globalFlowY = 0
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const fromIdx = indexById.get(e.from)
    const toIdx = indexById.get(e.to)
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue
    const pairKey = `${fromIdx}->${toIdx}`
    if (seenPair.has(pairKey)) continue
    seenPair.add(pairKey)
    const a = stars[fromIdx]!
    const b = stars[toIdx]!
    const dx = b.worldX - a.worldX
    const dy = b.worldY - a.worldY
    const dist = Math.hypot(dx, dy)
    if (dist > 1e-3) {
      globalFlowX += dx / dist
      globalFlowY += dy / dist
    }
    const h = hashString(pairKey)
    lines.push({
      fromIdx,
      toIdx,
      fromPalette: a.paletteIdx,
      toPalette: b.paletteIdx,
      fromStage: a.flowStage,
      jitter: ((h & 0xffff) / 65536) * 0.14,
    })
  }

  let srcX = 0
  let srcY = 0
  let srcW = 0
  let dstX = 0
  let dstY = 0
  let dstW = 0
  for (let i = 0; i < n; i++) {
    const s = stars[i]!
    const ws = Math.max(0, 0.45 - s.flowStage) + (s.role === 'input' ? 0.8 : 0)
    const wd = Math.max(0, s.flowStage - 0.55) + (s.role === 'output' ? 1.0 : 0)
    if (ws > 0) {
      srcX += s.worldX * ws
      srcY += s.worldY * ws
      srcW += ws
    }
    if (wd > 0) {
      dstX += s.worldX * wd
      dstY += s.worldY * wd
      dstW += wd
    }
  }
  if (srcW > 0 && dstW > 0) {
    const spanDx = dstX / dstW - srcX / srcW
    const spanDy = dstY / dstW - srcY / srcW
    const spanLen = Math.hypot(spanDx, spanDy)
    if (spanLen > 1e-3) {
      globalFlowX += (spanDx / spanLen) * 2.5
      globalFlowY += (spanDy / spanLen) * 2.5
    }
  }
  const gLen = Math.hypot(globalFlowX, globalFlowY)
  const baseDirX = gLen > 1e-4 ? globalFlowX / gLen : 1
  const baseDirY = gLen > 1e-4 ? globalFlowY / gLen : 0

  const centerX = n > 0 ? sumX / n : 0
  const centerY = n > 0 ? sumY / n : 0
  let cxx = 0
  let cxy = 0
  let cyy = 0
  for (let i = 0; i < n; i++) {
    const s = stars[i]!
    const dx = s.worldX - centerX
    const dy = s.worldY - centerY
    cxx += dx * dx
    cxy += dx * dy
    cyy += dy * dy
  }
  const invN = n > 0 ? 1 / n : 1
  cxx *= invN
  cxy *= invN
  cyy *= invN

  let bandAngle =
    Math.abs(cxy) < 1e-3 && Math.abs(cxx - cyy) < 1e-3
      ? Math.atan2(baseDirY, baseDirX)
      : 0.5 * Math.atan2(2 * cxy, cxx - cyy)
  if (Math.cos(bandAngle) * baseDirX + Math.sin(bandAngle) * baseDirY < 0) {
    bandAngle += Math.PI
  }

  const bounds = n
    ? { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, width: maxX - minX, height: maxY - minY }
    : { cx: 220, cy: 160, width: 0, height: 0 }
  return { stars, lines, bandAngle, bounds }
}
