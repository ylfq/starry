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

/** 触发从节点图直接过渡切换至星图的单一缩放阈值（低于 16% 直接触发整层平滑切换）。 */
export const GALAXY_SWITCH_ZOOM = 0.16
/** 退出星图切回节点图的微小回差阈值（16.5% 以上直接平滑切回节点图，防止临界点微抖闪烁）。 */
export const GALAXY_EXIT_ZOOM = 0.165
/** 星河模式允许的最小缩放倍率（4%）。 */
export const GALAXY_MIN_ZOOM = 0.04
/** 恒星基准尺寸对应的参考缩放倍率（10% 缩放处为 1.0×）。 */
export const GALAXY_REF_ZOOM = 0.1
/** 三维深空视锥无缝平铺基准缩放（略低于 `GALAXY_MIN_ZOOM`，确保任意缩放下周期边界恒在屏幕外）。 */
export const BG_TILE_MIN_ZOOM = 0.036

/** 天文星光调色板（高明度星光辉光与外晕色温）。 */
export const STAR_PALETTE = [
  { glow: '#5ee3f5', tint: '#38bdf8' }, // 0: 青蓝星（f32 / 标量）
  { glow: '#5ce59a', tint: '#34d399' }, // 1: 翠星（vec2 / UV）
  { glow: '#ffc766', tint: '#f59e0b' }, // 2: 暖金主星（vec3 / Color / Output）
  { glow: '#ed84eb', tint: '#d946ef' }, // 3: 紫红星（vec4）
  { glow: '#78b4ff', tint: '#3b82f6' }, // 4: 蓝巨星（int / ivec）
  { glow: '#ebe064', tint: '#eab308' }, // 5: 柠金星（uint / uvec）
  { glow: '#fc8d96', tint: '#f43f5e' }, // 6: 玫瑰星（bool / bvec）
  { glow: '#be98ff', tint: '#8b5cf6' }, // 7: 紫罗兰星（mat）
  { glow: '#b8d4ff', tint: '#60a5fa' }, // 8: 银白星
] as const

/** 计算恒星随视口缩放的次线性缩放系数（0.55 次幂衰减）。 */
export function computeStarZoomScale(zoom: number): number {
  const ratio = Math.max(0.02, zoom) / GALAXY_REF_ZOOM
  return Math.max(0.52, Math.min(1.55, Math.pow(ratio, 0.55)))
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

/** 完整星座星河场景模型（仅含真实节点星、有向星座连线与输入->输出主轴方向角）。 */
export interface GalaxyField {
  readonly stars: readonly GalaxyStar[]
  readonly lines: readonly ConstellationLine[]
  readonly bandAngle: number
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

/** 仅依据真实节点位置与连线拓扑构建纯净星座星河模型（O(N + E)）。 */
export function buildGalaxyField(
  graph: Graph,
  metaById: ReadonlyMap<string, NodeRenderMeta>,
): GalaxyField {
  const nodes = graph.nodes
  const edges = graph.edges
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
  for (let i = 0; i < n; i++) {
    const node: GNode = nodes[i]!
    const center = posById.get(node.id)!
    sumX += center.x
    sumY += center.y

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
      subtitle: nodeSubtitle(node),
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

  return { stars, lines, bandAngle }
}
