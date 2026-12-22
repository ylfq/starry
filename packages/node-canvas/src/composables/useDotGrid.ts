/**
 * 节点画布自适应缩放点阵背景渲染与八度过渡动画组合式函数。
 * 承担 DOM `<canvas>` 离屏圆点位图烘焙、2D 批量盖印绘制及跨阈值 150ms 平滑过渡，
 * 底层八度数学计算委托给无 DOM 依赖的 `core/DotGrid.ts`。
 */

import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  DOT_GRID_RADIUS_PX,
  computeDotGridRange,
  resolveDotGridLayers,
  resolveDotGridOctave,
  type DotGridLayer,
} from '../core/DotGrid'
import type { Point } from '../core/WirePath'

const TAU = Math.PI * 2
const DOT_GRID_TRANSITION_MS = 150
const DOT_RGB = '132, 162, 212'
const DOT_SPRITE_CSS_SIZE = 6
const DOT_GRID_BG_COLOR = '#080b11'

interface CachedDotSprite {
  readonly scaleKey: number
  readonly cssSize: number
  readonly canvas: HTMLCanvasElement
}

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

/** 遍历单层可见点阵格点（跳过粗层重合交点）。 */
function forEachLayerDot(
  cssWidth: number,
  cssHeight: number,
  offset: Point,
  layer: DotGridLayer,
  visit: (x: number, y: number) => void,
): void {
  const range = computeDotGridRange(cssWidth, cssHeight, offset, layer.step)
  if (!range) return
  const ox = Number.isFinite(offset.x) ? offset.x : 0
  const oy = Number.isFinite(offset.y) ? offset.y : 0
  const skip = layer.skipMultiple
  for (let j = range.jStart; j <= range.jEnd; j++) {
    const y = oy + j * layer.step
    const jOnCoarse = skip > 1 && j % skip === 0
    for (let i = range.iStart; i <= range.iEnd; i++) {
      if (jOnCoarse && i % skip === 0) continue
      visit(ox + i * layer.step, y)
    }
  }
}

/** 在 2D 画布上下文中以双精度世界仿射坐标直接绘制自适应点阵（与 `.world` DOM 变换矩阵严格同源零抖动）。 */
export function paintAdaptiveDotGrid(
  ctx: CanvasRenderingContext2D,
  cssWidth: number,
  cssHeight: number,
  scaleX: number,
  scaleY: number,
  offset: Point,
  layers: readonly DotGridLayer[],
  backgroundColor = DOT_GRID_BG_COLOR,
): void {
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0)
  if (backgroundColor) {
    ctx.globalAlpha = 1
    ctx.fillStyle = backgroundColor
    ctx.fillRect(0, 0, cssWidth, cssHeight)
  } else {
    ctx.clearRect(0, 0, cssWidth, cssHeight)
  }
  if (layers.length === 0 || cssWidth <= 0 || cssHeight <= 0) return

  const sprite = resolveDotSprite(scaleX, scaleY)
  if (sprite) {
    const drawSize = sprite.cssSize
    const halfDraw = drawSize * 0.5
    const prevAlpha = ctx.globalAlpha
    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l]!
      ctx.globalAlpha = layer.alpha
      forEachLayerDot(cssWidth, cssHeight, offset, layer, (x, y) => {
        ctx.drawImage(sprite.canvas, x - halfDraw, y - halfDraw, drawSize, drawSize)
      })
    }
    ctx.globalAlpha = prevAlpha
    return
  }

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l]!
    ctx.fillStyle = `rgba(${DOT_RGB}, ${Number(layer.alpha.toFixed(4))})`
    ctx.beginPath()
    forEachLayerDot(cssWidth, cssHeight, offset, layer, (x, y) => {
      ctx.moveTo(x + DOT_GRID_RADIUS_PX, y)
      ctx.arc(x, y, DOT_GRID_RADIUS_PX, 0, TAU)
    })
    ctx.fill()
  }
}

/** 管理画布背景点阵的八度阈值过渡动画与 2D Canvas 自动重绘。 */
export function useDotGrid(options: {
  canvas: Ref<HTMLCanvasElement | undefined>
  bounds: Ref<{ width: number; height: number }>
  offset: Ref<Point>
  zoom: Ref<number>
  opacity: ComputedRef<number>
}) {
  let gridCtx: CanvasRenderingContext2D | null = null
  const fromOctave = ref(resolveDotGridOctave(options.zoom.value))
  const toOctave = ref(fromOctave.value)
  const progress = ref(1)
  let initialized = false
  let switchRaf = 0

  function cancelSwitchRaf(): void {
    if (switchRaf) {
      cancelAnimationFrame(switchRaf)
      switchRaf = 0
    }
  }

  function startOctaveTransition(nextOctave: number): void {
    cancelSwitchRaf()
    const reduced =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    if (reduced || options.opacity.value <= 0.01) {
      fromOctave.value = nextOctave
      toOctave.value = nextOctave
      progress.value = 1
      return
    }

    let initialProgress = 0
    if (progress.value < 1 && nextOctave === fromOctave.value) {
      // 过渡中途反向跨回原八度：对称翻转进度以保持当前细层瞬时透明度连续无跳变
      initialProgress = 1 - progress.value
      fromOctave.value = toOctave.value
      toOctave.value = nextOctave
    } else {
      fromOctave.value = toOctave.value
      toOctave.value = nextOctave
    }

    progress.value = initialProgress
    const remainingSpan = 1 - initialProgress
    const duration = Math.max(40, DOT_GRID_TRANSITION_MS * remainingSpan)
    const startTime = performance.now()

    const step = (now: number) => {
      const rawT = Math.min(1, (now - startTime) / duration)
      const eased = 1 - Math.pow(1 - rawT, 3)
      if (rawT >= 1) {
        fromOctave.value = toOctave.value
        progress.value = 1
        switchRaf = 0
        return
      }
      progress.value = initialProgress + remainingSpan * eased
      switchRaf = requestAnimationFrame(step)
    }
    switchRaf = requestAnimationFrame(step)
  }

  watch(
    [options.zoom, () => options.bounds.value.width > 0],
    ([z, hasBounds]) => {
      if (!initialized) {
        const initial = resolveDotGridOctave(z)
        fromOctave.value = initial
        toOctave.value = initial
        progress.value = 1
        if (hasBounds) initialized = true
        return
      }
      const nextOctave = resolveDotGridOctave(z, toOctave.value)
      if (nextOctave !== toOctave.value) {
        startOctaveTransition(nextOctave)
      }
    },
    { immediate: true },
  )

  const layers = computed(() =>
    resolveDotGridLayers({
      zoom: options.zoom.value,
      fromOctave: fromOctave.value,
      toOctave: toOctave.value,
      progress: progress.value,
      opacity: options.opacity.value,
    }),
  )

  function draw(): void {
    const canvas = options.canvas.value
    if (!canvas) return
    const { width, height } = options.bounds.value
    if (width <= 0 || height <= 0) return

    // 背景微点阵无需超过 1.5x 物理分辨率，显著降低高分屏每帧像素填充与显存占用
    const dpr = Math.min(1.5, Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))
    const bw = Math.max(1, Math.round(width * dpr))
    const bh = Math.max(1, Math.round(height * dpr))
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw
      canvas.height = bh
      gridCtx = null
    }
    if (!gridCtx) {
      gridCtx = canvas.getContext('2d', { alpha: false })
      if (!gridCtx) return
    }

    paintAdaptiveDotGrid(gridCtx, width, height, bw / width, bh / height, options.offset.value, layers.value)
  }

  watch([options.canvas, options.bounds, options.offset, options.zoom, layers], draw, {
    flush: 'post',
    immediate: true,
  })

  onBeforeUnmount(cancelSwitchRaf)

  return { layers }
}
