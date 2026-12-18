/**
 * 节点画布自适应缩放点阵背景（Zero-Jitter Float64 Canvas Dot Grid）纯逻辑计算与绘制引擎。
 *
 * 消除缩放抖动原理：
 * - CSS `background-size` + `background-repeat: repeat` 在浏览器排版引擎内部会将瓦片周期量化至 `1/64px`（`LayoutUnit`），
 *   连续阻尼缩放时数十列瓦片的周期量化误差会累积为 `0.8px ~ 2px` 的锯齿状周期性抖动；
 * - 改由独立背景 `<canvas>` 直接按与节点层 `.world` 完全一致的 IEEE-754 双精度仿射变换 `x = offset.x + i * (worldStep * zoom)`
 *   逐点绘制抗锯齿圆点，零步长量化、零瓦片累积误差，确保任意缩放锚点与任意漫游偏移下点阵与节点绝对刚性锁步；
 * - 保持带回差单一阈值直接过渡切换：稳态仅绘制单层均匀实心点阵（无半虚半实），跨阈值时粗细点集严格互斥（零重复叠绘）。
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
const TAU = Math.PI * 2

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

/** 最小化 2D 绘图上下文结构接口（保持 `@starry/node-canvas/core` 零 DOM 强耦合且易于测试）。 */
export interface DotGridCanvasContext {
  fillStyle: string | CanvasGradient | CanvasPattern
  globalAlpha?: number
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void
  clearRect(x: number, y: number, w: number, h: number): void
  fillRect?: (x: number, y: number, w: number, h: number) => void
  drawImage?: (image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number) => void
  beginPath(): void
  moveTo(x: number, y: number): void
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void
  fill(): void
}

/** 离屏抗锯齿圆点印章缓存（避免平移/缩放每帧对上千个圆点执行 GPU 矢量路径细分）。 */
interface CachedDotSprite {
  readonly scaleKey: number
  readonly cssSize: number
  readonly canvas: HTMLCanvasElement
}

const DOT_RGB = '132, 162, 212'
const DOT_SPRITE_CSS_SIZE = 6
let cachedDotSprite: CachedDotSprite | null = null

/** 按当前物理像素倍率惰性烘焙单枚抗锯齿圆点离屏位图，供 `drawImage` 高速批量盖印。 */
function resolveDotSprite(scaleX: number, scaleY: number): CachedDotSprite | null {
  if (typeof document === 'undefined') return null
  const scale = Math.max(1, Math.min(2, Math.max(scaleX, scaleY)))
  const scaleKey = Math.round(scale * 20) / 20
  if (cachedDotSprite && cachedDotSprite.scaleKey === scaleKey) {
    return cachedDotSprite
  }

  const canvas = document.createElement('canvas')
  const pxSize = Math.max(6, Math.ceil(DOT_SPRITE_CSS_SIZE * scaleKey))
  canvas.width = pxSize
  canvas.height = pxSize
  const sctx = canvas.getContext('2d')
  if (!sctx) return null

  const actualScale = pxSize / DOT_SPRITE_CSS_SIZE
  const center = DOT_SPRITE_CSS_SIZE * 0.5
  sctx.setTransform(actualScale, 0, 0, actualScale, 0, 0)
  sctx.fillStyle = `rgb(${DOT_RGB})`
  sctx.beginPath()
  sctx.arc(center, center, DOT_GRID_RADIUS_PX, 0, TAU)
  sctx.fill()

  cachedDotSprite = { scaleKey, cssSize: DOT_SPRITE_CSS_SIZE, canvas }
  return cachedDotSprite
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

/**
 * 在 2D 画布上下文中以双精度世界仿射坐标直接绘制自适应点阵（与 `.world` DOM 变换矩阵严格同源零抖动）。
 * 优先使用离屏预烘焙圆点位图 `drawImage` 批量盖印，避免每帧触发上千条矢量 `arc()` GPU 路径细分；
 * 传入 `backgroundColor` 时配合不透明 2D 上下文（`alpha: false`）直接实色清屏，减少合成器透明混合开销。
 */
export function paintAdaptiveDotGrid(
  ctx: DotGridCanvasContext,
  cssWidth: number,
  cssHeight: number,
  scaleX: number,
  scaleY: number,
  offset: Point,
  layers: readonly DotGridLayer[],
  backgroundColor?: string,
): void {
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0)
  if (backgroundColor && ctx.fillRect) {
    ctx.globalAlpha = 1
    ctx.fillStyle = backgroundColor
    ctx.fillRect(0, 0, cssWidth, cssHeight)
  } else {
    ctx.clearRect(0, 0, cssWidth, cssHeight)
  }
  if (layers.length === 0 || cssWidth <= 0 || cssHeight <= 0) return

  const ox = Number.isFinite(offset.x) ? offset.x : 0
  const oy = Number.isFinite(offset.y) ? offset.y : 0
  const margin = DOT_GRID_RADIUS_PX + 1.5
  const sprite = ctx.drawImage ? resolveDotSprite(scaleX, scaleY) : null

  if (sprite && ctx.drawImage) {
    const drawSize = sprite.cssSize
    const halfDraw = drawSize * 0.5
    const prevAlpha = ctx.globalAlpha ?? 1

    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l]!
      const step = layer.step
      if (!(step >= 2)) continue

      const iStart = Math.ceil((-margin - ox) / step)
      const iEnd = Math.floor((cssWidth + margin - ox) / step)
      const jStart = Math.ceil((-margin - oy) / step)
      const jEnd = Math.floor((cssHeight + margin - oy) / step)
      if (iEnd < iStart || jEnd < jStart) continue

      const skip = layer.skipMultiple
      ctx.globalAlpha = layer.alpha

      for (let j = jStart; j <= jEnd; j++) {
        const dy = oy + j * step - halfDraw
        const jOnCoarse = skip > 1 && j % skip === 0
        for (let i = iStart; i <= iEnd; i++) {
          if (jOnCoarse && i % skip === 0) continue
          const dx = ox + i * step - halfDraw
          ctx.drawImage(sprite.canvas, dx, dy, drawSize, drawSize)
        }
      }
    }

    ctx.globalAlpha = prevAlpha
    return
  }

  // 无 DOM/离屏位图环境回退路径：单层合并为单次 beginPath + fill，避免逐行多次提交绘制
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l]!
    const step = layer.step
    if (!(step >= 2)) continue

    const iStart = Math.ceil((-margin - ox) / step)
    const iEnd = Math.floor((cssWidth + margin - ox) / step)
    const jStart = Math.ceil((-margin - oy) / step)
    const jEnd = Math.floor((cssHeight + margin - oy) / step)
    if (iEnd < iStart || jEnd < jStart) continue

    const skip = layer.skipMultiple
    ctx.fillStyle = `rgba(${DOT_RGB}, ${Number(layer.alpha.toFixed(4))})`
    ctx.beginPath()

    for (let j = jStart; j <= jEnd; j++) {
      const y = oy + j * step
      const jOnCoarse = skip > 1 && j % skip === 0
      for (let i = iStart; i <= iEnd; i++) {
        if (jOnCoarse && i % skip === 0) continue
        const x = ox + i * step
        ctx.moveTo(x + DOT_GRID_RADIUS_PX, y)
        ctx.arc(x, y, DOT_GRID_RADIUS_PX, 0, TAU)
      }
    }
    ctx.fill()
  }
}
