/**
 * 节点分布驱动的星座星河空间模型。
 * 严格遵循「仅真实节点成星」原则，不生成任何非节点假星；
 * 通过 $O(N)$ PCA 计算节点空间主轴与跨度以引导星河云带走向，并将连线映射为星座直线。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
  type NodeRenderMeta,
} from '@starry/node-canvas'
import type { GNode, Graph, PortType } from '../../graph'
import { definitionOf, nodeEn, nodeLabel, outputsOf } from '../../graph'
import { portTypes } from '../PortTypes'

/** 星河淡入起始缩放（22% 以下开始无缝过渡）。 */
export const GALAXY_START_ZOOM = 0.22
/** 完全进入星河视界的缩放阈值（11% 以下为完整星河态）。 */
export const GALAXY_FULL_ZOOM = 0.11
/** 星河模式允许的最小缩放倍率（4%，可更开阔地全景俯瞰整片星座星河）。 */
export const GALAXY_MIN_ZOOM = 0.04
/** 恒星基准尺寸对应的参考缩放倍率（10% 缩放处为 1.0×）。 */
export const GALAXY_REF_ZOOM = 0.10

/** 天文星光调色板（高明度星光色温，供离屏光学恒星 Sprite 预烘焙使用）。 */
export const STAR_PALETTE = [
  { core: '#ecfcff', glow: '#5ee3f5', tint: '#38bdf8' }, // 0: 青蓝星（f32 / 标量）
  { core: '#eefff5', glow: '#5ce59a', tint: '#34d399' }, // 1: 翠星（vec2 / UV）
  { core: '#fff8eb', glow: '#ffc766', tint: '#f59e0b' }, // 2: 暖金主星（vec3 / Color / Output）
  { core: '#fef0ff', glow: '#ed84eb', tint: '#d946ef' }, // 3: 紫红星（vec4）
  { core: '#eff6ff', glow: '#78b4ff', tint: '#3b82f6' }, // 4: 蓝巨星（int / ivec）
  { core: '#fefce8', glow: '#ebe064', tint: '#eab308' }, // 5: 柠金星（uint / uvec）
  { core: '#fff1f2', glow: '#fc8d96', tint: '#f43f5e' }, // 6: 玫瑰星（bool / bvec）
  { core: '#f5f0ff', glow: '#be98ff', tint: '#8b5cf6' }, // 7: 紫罗兰星（mat）
  { core: '#f4f8ff', glow: '#b8d4ff', tint: '#60a5fa' }, // 8: 银白星
] as const

export const PALETTE_COUNT = STAR_PALETTE.length

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** 计算当前缩放对应的星河过渡进度（`0` = 纯编辑态，`1` = 完整星河态）。 */
export function computeGalaxyProgress(zoom: number): number {
  if (zoom >= GALAXY_START_ZOOM) return 0
  if (zoom <= GALAXY_FULL_ZOOM) return 1
  return smoothstep(GALAXY_START_ZOOM, GALAXY_FULL_ZOOM, zoom)
}

/** 计算节点卡片层的平滑淡出不透明度（在 22% -> 13% 间无缝退场，与恒星点亮叠化衔接）。 */
export function computeWorldOpacity(zoom: number): number {
  if (zoom >= GALAXY_START_ZOOM) return 1
  if (zoom <= 0.13) return 0
  return 1 - smoothstep(GALAXY_START_ZOOM, 0.13, zoom)
}

/**
 * 计算恒星随视口缩放的次线性缩放系数：
 * 星星尺寸随缩放自然变化，但采用 `0.55` 次幂衰减，使其缩小倍率明显低于实际星图缩放倍率，
 * 在大范围拉远俯瞰时依然保留精致的光学轮廓与星芒细节。
 */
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
  /** 星等分级：0 = 一等主星（输入/输出锚点星或高度数枢纽），1 = 二等亮星，2 = 三等恒星。 */
  readonly magnitude: 0 | 1 | 2
  /** 星座锚点角色：`input`（输入源星）、`output`（输出主星）或 `normal`（中间运算星）。 */
  readonly role: 'input' | 'output' | 'normal'
  readonly paletteIdx: number
  readonly colorHex: string
  /** 离屏光学贴图渲染半径（CSS 逻辑像素）。 */
  readonly spriteRadius: number
  /** 星座直线在星核周围保留的留白间隙（CSS 逻辑像素）。 */
  readonly clearance: number
  /** 星图注记避让方向：`-1` 置左（当连线集中在右侧时），`1` 置右。 */
  readonly labelSide: -1 | 1
  readonly phase: number
  readonly twinkleSpeed: number
}

/** 节点间真实连线对应的星座直线。 */
export interface ConstellationLine {
  readonly fromIdx: number
  readonly toIdx: number
  readonly fromPalette: number
  readonly toPalette: number
  readonly pulsePhase: number
  readonly pulseSpeed: number
}

/** 由节点真实分布 PCA 推导出的银河星云主轴包络。 */
export interface GalaxyBand {
  readonly centerX: number
  readonly centerY: number
  readonly angle: number
  readonly radiusMajor: number
  readonly radiusMinor: number
}

/** 完整星座星河场景模型（仅含真实节点星、星座直线与节点分布星云参数）。 */
export interface GalaxyField {
  readonly stars: readonly GalaxyStar[]
  readonly lines: readonly ConstellationLine[]
  readonly band: GalaxyBand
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
  if (kind === 'output') return 2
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

/** 仅依据真实节点位置与连线拓扑构建纯净星座星河模型（$O(N + E)$）。 */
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

  let sumX = 0
  let sumY = 0
  for (let i = 0; i < n; i++) {
    const node: GNode = nodes[i]!
    const center = posById.get(node.id)!
    const worldX = center.x
    const worldY = center.y
    sumX += worldX
    sumY += worldY

    const degree = degreeById.get(node.id) ?? 0
    const def = definitionOf(node.kind)
    const role: 'input' | 'output' | 'normal' =
      node.kind === 'output' || def.group === '输出'
        ? 'output'
        : def.group === '输入'
          ? 'input'
          : 'normal'
    const magnitude: 0 | 1 | 2 = role !== 'normal' || degree >= 4 ? 0 : degree >= 2 ? 1 : 2
    const primaryOutType = outputsOf(node)[0]?.type
    const paletteIdx = portTypeToPalette(primaryOutType, node.kind)
    const h = hashString(node.id)
    const u1 = (h & 0xffff) / 65536
    const u2 = ((h >>> 16) & 0xffff) / 65536

    const spriteRadius =
      role === 'output'
        ? 54
        : role === 'input'
          ? 50
          : magnitude === 0
            ? 42 + Math.min(8, degree * 1.1)
            : magnitude === 1
              ? 32 + degree * 1.5
              : 26 + degree * 1.6
    const clearance =
      role === 'output' ? 11 : role === 'input' ? 10 : magnitude === 0 ? 8.5 : magnitude === 1 ? 6.5 : 5.5
    const labelSide: -1 | 1 = (neighborDxById.get(node.id) ?? 0) > 24 ? -1 : 1

    stars[i] = {
      id: node.id,
      kind: node.kind,
      title: nodeLabel(node),
      subtitle: nodeEn(node),
      worldX,
      worldY,
      degree,
      magnitude,
      role,
      paletteIdx,
      colorHex: primaryOutType ? portTypes[primaryOutType].color : def.color,
      spriteRadius,
      clearance,
      labelSide,
      phase: u1 * Math.PI * 2,
      twinkleSpeed: 0.75 + u2 * 0.85,
    }
    indexById.set(node.id, i)
  }

  // PCA 主轴：严格按照全部节点的空间分布方向铺展星河云带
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

  const angle = Math.abs(cxy) < 1e-3 && Math.abs(cxx - cyy) < 1e-3 ? -0.18 : 0.5 * Math.atan2(2 * cxy, cxx - cyy)
  const cosA = Math.cos(angle)
  const sinA = Math.sin(angle)

  let maxProjMajor = 460
  let maxProjMinor = 220
  for (let i = 0; i < n; i++) {
    const s = stars[i]!
    const dx = s.worldX - centerX
    const dy = s.worldY - centerY
    const u = Math.abs(dx * cosA + dy * sinA)
    const v = Math.abs(-dx * sinA + dy * cosA)
    if (u > maxProjMajor) maxProjMajor = u
    if (v > maxProjMinor) maxProjMinor = v
  }
  const radiusMajor = Math.max(820, maxProjMajor * 1.55 + 360)
  const radiusMinor = Math.max(360, Math.min(radiusMajor * 0.58, maxProjMinor * 1.35 + 220))
  const band: GalaxyBand = { centerX, centerY, angle, radiusMajor, radiusMinor }

  // 星座直线（去重同一对无向节点间的重复边渲染，避免叠加发粗）
  const lines: ConstellationLine[] = []
  const seenPair = new Set<string>()
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const fromIdx = indexById.get(e.from)
    const toIdx = indexById.get(e.to)
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue
    const pairKey = `${fromIdx}->${toIdx}`
    if (seenPair.has(pairKey)) continue
    seenPair.add(pairKey)
    const h = hashString(pairKey)
    lines.push({
      fromIdx,
      toIdx,
      fromPalette: stars[fromIdx]!.paletteIdx,
      toPalette: stars[toIdx]!.paletteIdx,
      pulsePhase: (h & 0xffff) / 65536,
      pulseSpeed: 0.14 + (((h >>> 16) & 0xffff) / 65536) * 0.12,
    })
  }

  return { stars, lines, band }
}
