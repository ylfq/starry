/**
 * 节点画布自适应缩放点阵背景（Zero-Jitter Float64 Dot Grid）纯数学八度计算核心。
 * 零 DOM / 零框架依赖，供 `@starry/node-canvas` 2D 渲染层或其他宿主渲染后端共享。
 */

import type { Point } from './WirePath'

const DOT_GRID_DENSITY = 0.6

/** 默认世界基准点阵步长（原 20px 基准的 60% 密度，100% 缩放下约 `33.33px` 屏幕间距）。 */
export const DEFAULT_DOT_GRID_STEP = 20 / DOT_GRID_DENSITY

/** 缩小视图触发粗化切换的屏幕像素步长下限阈值（切换后新八度步长为 `45px`）。 */
export const DOT_GRID_COARSEN_PX = 13.5 / DOT_GRID_DENSITY
/** 放大视图触发细分切换的屏幕像素步长上限阈值（切换后新八度步长为 `23.75px`）。 */
export const DOT_GRID_SUBDIVIDE_PX = 28.5 / DOT_GRID_DENSITY
const IDEAL_SCREEN_STEP_PX = 20 / DOT_GRID_DENSITY

/** 圆点屏幕空间等效抗锯齿半径（对应原尺寸的 130%）。 */
export const DOT_GRID_RADIUS_PX = 1.35

const BASE_DOT_ALPHA = 0.2
const ALPHA_EPSILON = 0.0015

/** 单层待绘制点阵规格（纯双精度浮点步长，无任何像素网格量化）。 */
export interface DotGridLayer {
  /** 该层圆点在屏幕 CSS 像素空间中的精确双精度浮点间距。 */
  readonly step: number
  /** 该层圆点不透明度（`0..1`）。 */
  readonly alpha: number
  /**
   * 细层在过渡期跳过的整数倍步幅（例如 `2` 表示跳过 `i % 2 === 0 && j % 2 === 0` 的粗层交点，
   * 交由粗层单独绘制，避免重合点双次叠绘）。稳态单层为 `0`。
   */
  readonly skipMultiple: number
}

/** 点阵八度阈值过渡计算参数。 */
export interface DotGridTransitionInput {
  readonly zoom: number
  readonly fromOctave: number
  readonly toOctave: number
  /** 阈值切换动画归一化进度（`0..1`，稳态为 `1`）。 */
  readonly progress: number
  readonly opacity?: number | undefined
  readonly baseStep?: number | undefined
}

/** 单层可见点阵在离散格点坐标系下的起止整数索引范围。 */
export interface DotGridIndexRange {
  readonly iStart: number
  readonly iEnd: number
  readonly jStart: number
  readonly jEnd: number
}

/**
 * 根据当前缩放倍率与上一激活八度，按带回差的上下限阈值判定目标离散八度索引 `k`（世界步长 = `baseStep * 2^k`）。
 */
export function resolveDotGridOctave(
  zoom: number,
  currentOctave?: number,
  baseStep = DEFAULT_DOT_GRID_STEP,
): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const step0 = Number.isFinite(baseStep) && baseStep > 0 ? baseStep : DEFAULT_DOT_GRID_STEP

  if (currentOctave !== undefined && Number.isInteger(currentOctave)) {
    let k = currentOctave
    while (step0 * Math.pow(2, k) * z < DOT_GRID_COARSEN_PX && k < 20) {
      k++
    }
    while (step0 * Math.pow(2, k) * z > DOT_GRID_SUBDIVIDE_PX && k > -20) {
      k--
    }
    return k
  }

  return Math.round(Math.log2(IDEAL_SCREEN_STEP_PX / (step0 * z)))
}

/**
 * 解析当前帧需要绘制的精确浮点点阵层列表（稳态恒为 1 层，仅跨阈值 `150ms` 过渡期内为互斥的粗细 2 层）。
 */
export function resolveDotGridLayers(input: DotGridTransitionInput): readonly DotGridLayer[] {
  const rawOpacity = input.opacity ?? 1
  const clampedOpacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1
  if (clampedOpacity <= 0.01) return []

  const targetAlpha = BASE_DOT_ALPHA * clampedOpacity
  if (targetAlpha <= ALPHA_EPSILON) return []

  const z = Number.isFinite(input.zoom) && input.zoom > 0 ? input.zoom : 1
  const step0 =
    input.baseStep !== undefined && Number.isFinite(input.baseStep) && input.baseStep > 0
      ? input.baseStep
      : DEFAULT_DOT_GRID_STEP
  const p = Number.isFinite(input.progress) ? Math.max(0, Math.min(1, input.progress)) : 1

  if (input.fromOctave === input.toOctave || p >= 1) {
    return [{ step: step0 * Math.pow(2, input.toOctave) * z, alpha: targetAlpha, skipMultiple: 0 }]
  }

  if (p <= 0) {
    return [{ step: step0 * Math.pow(2, input.fromOctave) * z, alpha: targetAlpha, skipMultiple: 0 }]
  }

  const fineOctave = Math.min(input.fromOctave, input.toOctave)
  const coarseOctave = Math.max(input.fromOctave, input.toOctave)
  const ratio = Math.round(Math.pow(2, coarseOctave - fineOctave))

  const sFine = step0 * Math.pow(2, fineOctave) * z
  const sCoarse = sFine * ratio

  const fineWeight = input.toOctave < input.fromOctave ? p : 1 - p
  const alphaFine = targetAlpha * fineWeight
  if (alphaFine <= ALPHA_EPSILON) {
    return [{ step: sCoarse, alpha: targetAlpha, skipMultiple: 0 }]
  }
  if (targetAlpha - alphaFine <= ALPHA_EPSILON) {
    return [{ step: sFine, alpha: targetAlpha, skipMultiple: 0 }]
  }

  return [
    { step: sCoarse, alpha: targetAlpha, skipMultiple: 0 },
    { step: sFine, alpha: alphaFine, skipMultiple: ratio },
  ]
}

/** 计算给定视口尺寸与偏移下需要绘制的离散点阵索引范围；无可见格点时返回 `null`。 */
export function computeDotGridRange(
  cssWidth: number,
  cssHeight: number,
  offset: Point,
  step: number,
  margin = DOT_GRID_RADIUS_PX + 1.5,
): DotGridIndexRange | null {
  if (!(step >= 2) || cssWidth <= 0 || cssHeight <= 0) return null
  const ox = Number.isFinite(offset.x) ? offset.x : 0
  const oy = Number.isFinite(offset.y) ? offset.y : 0
  const iStart = Math.ceil((-margin - ox) / step)
  const iEnd = Math.floor((cssWidth + margin - ox) / step)
  const jStart = Math.ceil((-margin - oy) / step)
  const jEnd = Math.floor((cssHeight + margin - oy) / step)
  if (iEnd < iStart || jEnd < jStart) return null
  return { iStart, iEnd, jStart, jEnd }
}
