/**
 * 通用画布视口坐标变换、短时阻尼平滑缩放与平移、自适应居中与矩形可见性裁剪组合式函数。
 */

import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import type { NodeRenderMeta } from '../adapter/CanvasAdapter'
import type { BaseGraphNode, CanvasFrame } from '../core/GraphModel'
import {
  DEFAULT_LAYOUT_METRICS,
  nodeDimensions,
  previewBoxPosition,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'

/** 视口缩放边界配置。 */
export interface ViewportZoomBounds {
  readonly minZoom?: number | undefined
  readonly maxZoom?: number | undefined
  readonly fitMinZoom?: number | undefined
}

/** 视口状态与坐标换算句柄。 */
export type ViewportController<TNode extends BaseGraphNode = BaseGraphNode> = ReturnType<typeof useViewport<TNode>>

const TAU_DRAG_PAN_MS = 24
const TAU_WHEEL_ZOOM_MS = 42

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
}

/** 管理画布容器尺寸观测、短时平滑平移偏移、指针锚定零漂移缩放、平滑聚焦、矩形可见性判断与 `fit()` 自动居中。 */
export function useViewport<TNode extends BaseGraphNode>(
  surface: Ref<HTMLElement | undefined>,
  nodes: () => readonly TNode[],
  metaById: ComputedRef<Map<string, NodeRenderMeta>>,
  position: (node: TNode) => Point,
  metricsInput: CanvasLayoutMetrics | (() => CanvasLayoutMetrics) = DEFAULT_LAYOUT_METRICS,
  zoomBoundsInput: ViewportZoomBounds | (() => ViewportZoomBounds) = {},
  framesInput?: () => readonly CanvasFrame[],
) {
  const getMetrics = typeof metricsInput === 'function' ? metricsInput : () => metricsInput
  const getZoomBounds = typeof zoomBoundsInput === 'function' ? zoomBoundsInput : () => zoomBoundsInput
  const minZoom = () => getZoomBounds().minZoom ?? 0.15
  const maxZoom = () => getZoomBounds().maxZoom ?? 2
  const fitMinZoom = () => getZoomBounds().fitMinZoom ?? Math.max(0.15, minZoom())
  const bounds = ref({ width: 0, height: 0 })
  const offset = ref<Point>({ x: 0, y: 0 })
  const zoom = ref(1)

  let goalOffset: Point = { x: 0, y: 0 }
  let goalZoom = 1
  let activeTauMs = TAU_WHEEL_ZOOM_MS
  let dampFrame = 0
  let lastDampTime = 0

  let observer: ResizeObserver | undefined
  let flightFrame = 0

  function cancelFlight(): void {
    if (flightFrame) {
      cancelAnimationFrame(flightFrame)
      flightFrame = 0
      goalZoom = zoom.value
      goalOffset = { ...offset.value }
    }
  }

  function stopDamping(): void {
    if (dampFrame) {
      cancelAnimationFrame(dampFrame)
      dampFrame = 0
    }
  }

  /** 取消全部正在进行的视口过渡动画并将目标同步到当前瞬时视口。 */
  function cancelAnimation(): void {
    cancelFlight()
    stopDamping()
    goalZoom = zoom.value
    goalOffset = { ...offset.value }
  }

  function applyImmediate(nextZoom: number, nextOffset: Point): void {
    cancelFlight()
    stopDamping()
    zoom.value = nextZoom
    offset.value = nextOffset
    goalZoom = nextZoom
    goalOffset = { ...nextOffset }
  }

  function dampStep(now: number): void {
    const dt = Math.max(1, Math.min(48, now - lastDampTime))
    lastDampTime = now
    const alpha = 1 - Math.exp(-dt / Math.max(8, activeTauMs))

    const curZoom = zoom.value
    const curOffset = offset.value
    const zoomDiff = goalZoom - curZoom
    const dx = goalOffset.x - curOffset.x
    const dy = goalOffset.y - curOffset.y

    // 在视觉已无感知的亚像素尾部提前收敛停帧，避免拖拽/缩放结束后 rAF 长时间空转拉高 GPU 占用
    if (Math.abs(zoomDiff) <= Math.max(2e-4, goalZoom * 1.2e-3) && Math.hypot(dx, dy) <= 0.45) {
      zoom.value = goalZoom
      offset.value = { ...goalOffset }
      dampFrame = 0
      return
    }

    if (Math.abs(zoomDiff) > 1e-6) {
      // 对数空间平滑推进缩放，并以精确比例因子 k 同步偏移，确保指针锚点下方世界坐标零侧向漂移
      const nextZoom = Math.exp(Math.log(curZoom) + (Math.log(goalZoom) - Math.log(curZoom)) * alpha)
      const k = (nextZoom - curZoom) / zoomDiff
      zoom.value = nextZoom
      offset.value = {
        x: curOffset.x + dx * k,
        y: curOffset.y + dy * k,
      }
    } else {
      offset.value = {
        x: curOffset.x + dx * alpha,
        y: curOffset.y + dy * alpha,
      }
    }

    dampFrame = requestAnimationFrame(dampStep)
  }

  function startDamping(tauMs: number): void {
    activeTauMs = tauMs
    if (prefersReducedMotion()) {
      applyImmediate(goalZoom, goalOffset)
      return
    }
    if (!dampFrame) {
      lastDampTime = performance.now()
      dampFrame = requestAnimationFrame(dampStep)
    }
  }

  /** 开始手势拖拽平移前锚定当前视口偏移，返回拖拽基准起点。 */
  function beginPan(): Point {
    cancelFlight()
    goalOffset = { ...offset.value }
    return { ...offset.value }
  }

  /** 平移视口至目标偏移（默认启用短时阻尼平滑过渡）。 */
  function panTo(nextOffset: Point, smooth = true, tauMs = TAU_DRAG_PAN_MS): void {
    cancelFlight()
    if (!smooth || prefersReducedMotion()) {
      applyImmediate(goalZoom, nextOffset)
      return
    }
    goalOffset = { x: nextOffset.x, y: nextOffset.y }
    startDamping(tauMs)
  }

  /** 按增量平移视口目标偏移（支持连续滚轮平移累积）。 */
  function panBy(dx: number, dy: number, smooth = true, tauMs = TAU_WHEEL_ZOOM_MS): void {
    cancelFlight()
    panTo({ x: goalOffset.x + dx, y: goalOffset.y + dy }, smooth, tauMs)
  }

  /** 计算指定节点上方居中预览框的世界坐标。 */
  function previewPosition(node: TNode): Point {
    const metrics = getMetrics()
    const meta = metaById.value.get(node.id)
    const width = meta?.width ?? 200
    return previewBoxPosition(width, position(node), metrics.previewSize, metrics.previewGap)
  }

  /** 判断给定世界坐标矩形当前是否与可见视口相交（供外部缩略图/虚拟化按需渲染裁剪）。 */
  function isRectVisible(rect: { x: number; y: number; width: number; height: number }, margin = 32): boolean {
    const { width, height } = bounds.value
    if (width <= 0 || height <= 0) return true
    const scale = zoom.value
    const left = rect.x * scale + offset.value.x
    const top = rect.y * scale + offset.value.y
    const w = rect.width * scale
    const h = rect.height * scale
    return left + w >= -margin && top + h >= -margin && left <= width + margin && top <= height + margin
  }

  /** 展开节点预览后平滑平移到足以看清预览框的位置，保持当前缩放比例不变。 */
  function revealPreview(node: TNode): void {
    cancelFlight()
    const p = previewPosition(node)
    const size = getMetrics().previewSize * goalZoom
    const dx = p.x * goalZoom + goalOffset.x
    const dy = p.y * goalZoom + goalOffset.y
    panTo(
      {
        x: goalOffset.x + Math.max(8, Math.min(bounds.value.width - size - 8, dx)) - dx,
        y: goalOffset.y + Math.max(8, Math.min(bounds.value.height - size - 8, dy)) - dy,
      },
      true,
      TAU_WHEEL_ZOOM_MS,
    )
  }

  /** 将浏览器客户端坐标转换为相对画布容器左上角的局部像素坐标。 */
  function local(client: Point): Point {
    const rect = surface.value?.getBoundingClientRect()
    return { x: client.x - (rect?.left ?? 0), y: client.y - (rect?.top ?? 0) }
  }

  /** 将画布局部像素坐标转换为未缩放的世界坐标。 */
  function world(pixel: Point): Point {
    return { x: (pixel.x - offset.value.x) / zoom.value, y: (pixel.y - offset.value.y) / zoom.value }
  }

  /** 返回当前画布可视区域中心点对应的世界坐标。 */
  function centerPoint(): Point {
    return world({ x: bounds.value.width / 2, y: bounds.value.height / 2 })
  }

  /** 以指定局部锚点为中心设置目标缩放倍率，默认附带短时平滑阻尼过渡且保持锚点下方世界坐标静止。 */
  function setZoom(
    next: number,
    pivot: Point = { x: bounds.value.width / 2, y: bounds.value.height / 2 },
    smooth = true,
  ): void {
    cancelFlight()
    const scale = Math.min(maxZoom(), Math.max(minZoom(), next))
    if (!smooth || prefersReducedMotion()) {
      const fixedNow = world(pivot)
      applyImmediate(scale, { x: pivot.x - fixedNow.x * scale, y: pivot.y - fixedNow.y * scale })
      return
    }
    const fixedGoal = {
      x: (pivot.x - goalOffset.x) / goalZoom,
      y: (pivot.y - goalOffset.y) / goalZoom,
    }
    goalZoom = scale
    goalOffset = { x: pivot.x - fixedGoal.x * scale, y: pivot.y - fixedGoal.y * scale }
    startDamping(TAU_WHEEL_ZOOM_MS)
  }

  /** 基于当前目标缩放倍率按比例步进缩放（连续滚轮或连点工具栏 +/- 可流畅累加）。 */
  function zoomStep(
    factor: number,
    pivot: Point = { x: bounds.value.width / 2, y: bounds.value.height / 2 },
  ): void {
    cancelFlight()
    setZoom(goalZoom * factor, pivot, true)
  }

  /** 在指定时长内将视口平滑插值过渡到目标缩放与目标偏移。 */
  function animateCameraTo(targetZoom: number, targetOffset: Point, focusWorld: Point, durationMs: number): void {
    cancelFlight()
    stopDamping()
    const { width, height } = bounds.value
    if (!width || !height) return
    const clampedZoom = Math.min(maxZoom(), Math.max(minZoom(), targetZoom))
    if (prefersReducedMotion() || durationMs <= 0) {
      applyImmediate(clampedZoom, targetOffset)
      return
    }
    const startZoom = zoom.value
    const startTime = performance.now()
    const logStart = Math.log(startZoom)
    const logEnd = Math.log(clampedZoom)
    const startCenter = world({ x: width / 2, y: height / 2 })
    const endOffsetResidualX = targetOffset.x - (width / 2 - focusWorld.x * clampedZoom)
    const endOffsetResidualY = targetOffset.y - (height / 2 - focusWorld.y * clampedZoom)

    const step = (now: number) => {
      // 同一刷新周期中，rAF 时间戳可能早于事件处理时的 performance.now()。
      const rawT = Math.max(0, Math.min(1, (now - startTime) / durationMs))
      const t = 1 - Math.pow(1 - rawT, 3)
      const curZoom = rawT >= 1 ? clampedZoom : Math.exp(logStart + (logEnd - logStart) * t)
      const cx = startCenter.x + (focusWorld.x - startCenter.x) * t
      const cy = startCenter.y + (focusWorld.y - startCenter.y) * t
      const nextOff =
        rawT >= 1
          ? targetOffset
          : {
              x: width / 2 - cx * curZoom + endOffsetResidualX * t,
              y: height / 2 - cy * curZoom + endOffsetResidualY * t,
            }
      zoom.value = curZoom
      offset.value = nextOff
      goalZoom = curZoom
      goalOffset = { ...nextOff }
      if (rawT < 1) flightFrame = requestAnimationFrame(step)
      else flightFrame = 0
    }
    flightFrame = requestAnimationFrame(step)
  }

  /** 将视口平滑过渡并聚焦到指定世界坐标点与目标缩放倍率（尊重系统减少动态效果偏好）。 */
  function focusPoint(worldPt: Point, targetZoom = 1, durationMs = 240): void {
    const { width, height } = bounds.value
    if (!width || !height) return
    const clampedZoom = Math.min(maxZoom(), Math.max(minZoom(), targetZoom))
    const targetOffset: Point = {
      x: width / 2 - worldPt.x * clampedZoom,
      y: height / 2 - worldPt.y * clampedZoom,
    }
    animateCameraTo(clampedZoom, targetOffset, worldPt, durationMs)
  }

  /** 计算所有节点卡片、已展开预览框与框架注释的联合世界包围盒。 */
  const extent = computed(() => {
    const cards = nodes()
    const frames = framesInput?.() ?? []
    if (!cards.length && !frames.length) return { x: 0, y: 0, width: 480, height: 300 }
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    const metrics = getMetrics()
    for (let i = 0; i < cards.length; i++) {
      const n = cards[i]!
      const pos = position(n)
      const meta = metaById.value.get(n.id)
      const { width: w, height: h } = nodeDimensions(meta, metrics)
      const topY = meta?.previewEnabled ? previewPosition(n).y : pos.y
      if (pos.x < minX) minX = pos.x
      if (topY < minY) minY = topY
      if (pos.x + w > maxX) maxX = pos.x + w
      if (pos.y + h > maxY) maxY = pos.y + h
    }
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!
      if (f.x < minX) minX = f.x
      if (f.y < minY) minY = f.y
      if (f.x + f.width > maxX) maxX = f.x + f.width
      if (f.y + f.height > maxY) maxY = f.y + f.height
    }
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
  })

  /** 自适应缩放并居中显示整张节点图（同时计入实际 SVG `.wire-visible` 曲线边界；支持短时平滑过渡）。 */
  function fit(animate = false): void {
    const { width, height } = bounds.value
    if (!width || !height) return
    const cards = extent.value
    let left = cards.x
    let top = cards.y
    let right = cards.x + cards.width
    let bottom = cards.y + cards.height
    surface.value?.querySelectorAll<SVGPathElement>('.wire-visible').forEach(path => {
      const wire = path.getBBox()
      left = Math.min(left, wire.x)
      top = Math.min(top, wire.y)
      right = Math.max(right, wire.x + wire.width)
      bottom = Math.max(bottom, wire.y + wire.height)
    })
    const graphWidth = right - left
    const graphHeight = bottom - top
    const marginX = width < 550 ? 16 : 33
    const usableHeight = Math.max(110, height - 75)
    const scale = Math.max(
      fitMinZoom(),
      Math.min(1.12, (width - 2 * marginX) / graphWidth, (usableHeight - 32) / graphHeight),
    )
    const targetZoom = Math.abs(1 - scale) < 0.07 ? Math.min(1, scale) : scale
    const targetOffset: Point = {
      x: (width - graphWidth * targetZoom) / 2 - left * targetZoom,
      y: (usableHeight - graphHeight * targetZoom) / 2 - top * targetZoom + 12,
    }
    if (animate) {
      animateCameraTo(targetZoom, targetOffset, { x: (left + right) * 0.5, y: (top + bottom) * 0.5 }, 240)
      return
    }
    applyImmediate(targetZoom, targetOffset)
  }

  /** 处理画布滚轮事件：默认指针中心短时平滑缩放，按住 Shift 短时平滑平移。 */
  function wheel(event: WheelEvent): void {
    event.preventDefault()
    if (event.shiftKey) {
      panBy(-event.deltaY, -event.deltaX, true, TAU_WHEEL_ZOOM_MS)
      return
    }
    zoomStep(
      Math.exp(-Math.max(-180, Math.min(180, event.deltaY)) * 0.0018),
      local({ x: event.clientX, y: event.clientY }),
    )
  }

  onMounted(() => {
    if (surface.value) {
      let hasInitialFit = false
      observer = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect
        if (!rect?.width || !rect.height) return
        bounds.value = { width: rect.width, height: rect.height }
        if (!hasInitialFit) {
          hasInitialFit = true
          fit(false)
        }
      })
      observer.observe(surface.value)
    }
  })
  onBeforeUnmount(() => {
    cancelAnimation()
    observer?.disconnect()
  })

  return {
    bounds,
    offset,
    zoom,
    local,
    world,
    centerPoint,
    beginPan,
    panTo,
    panBy,
    setZoom,
    zoomStep,
    focusPoint,
    cancelAnimation,
    fit,
    wheel,
    previewPosition,
    revealPreview,
    isRectVisible,
  }
}
