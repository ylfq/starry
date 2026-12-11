/**
 * 通用画布视口坐标变换、缩放、滚轮平移、自适应居中与矩形可见性裁剪组合式函数。
 */

import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import type { NodeRenderMeta } from '../adapter/CanvasAdapter'
import type { BaseGraphNode } from '../core/GraphModel'
import {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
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

/** 管理画布容器尺寸观测、平移偏移、指针锚定缩放、平滑聚焦、矩形可见性判断与 `fit()` 自动居中。 */
export function useViewport<TNode extends BaseGraphNode>(
  surface: Ref<HTMLElement | undefined>,
  nodes: () => readonly TNode[],
  metaById: ComputedRef<Map<string, NodeRenderMeta>>,
  position: (node: TNode) => Point,
  metrics: CanvasLayoutMetrics = DEFAULT_LAYOUT_METRICS,
  zoomBounds: ViewportZoomBounds = {},
) {
  const minZoom = zoomBounds.minZoom ?? 0.15
  const maxZoom = zoomBounds.maxZoom ?? 2
  const fitMinZoom = zoomBounds.fitMinZoom ?? Math.max(0.15, minZoom)
  const bounds = ref({ width: 0, height: 0 })
  const offset = ref<Point>({ x: 0, y: 0 })
  const zoom = ref(1)
  let observer: ResizeObserver | undefined
  let animFrame = 0

  /** 取消正在进行的视口过渡动画（用户滚轮或拖拽时立刻接管）。 */
  function cancelAnimation(): void {
    if (animFrame) {
      cancelAnimationFrame(animFrame)
      animFrame = 0
    }
  }

  /** 计算指定节点上方居中预览框的世界坐标。 */
  function previewPosition(node: TNode): Point {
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

  /** 展开节点预览后仅平移到足以看清预览框的位置，保持当前缩放比例不变。 */
  function revealPreview(node: TNode): void {
    const p = previewPosition(node)
    const size = metrics.previewSize * zoom.value
    const dx = p.x * zoom.value + offset.value.x
    const dy = p.y * zoom.value + offset.value.y
    offset.value = {
      x: offset.value.x + Math.max(8, Math.min(bounds.value.width - size - 8, dx)) - dx,
      y: offset.value.y + Math.max(8, Math.min(bounds.value.height - size - 8, dy)) - dy,
    }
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

  /** 以指定局部锚点为中心设置缩放倍率，确保缩放前后锚点下方世界坐标不动。 */
  function setZoom(next: number, pivot: Point = { x: bounds.value.width / 2, y: bounds.value.height / 2 }): void {
    cancelAnimation()
    const fixed = world(pivot)
    const scale = Math.min(maxZoom, Math.max(minZoom, next))
    offset.value = { x: pivot.x - fixed.x * scale, y: pivot.y - fixed.y * scale }
    zoom.value = scale
  }

  /** 将视口平滑过渡并聚焦到指定世界坐标点与目标缩放倍率（尊重系统减少动态效果偏好）。 */
  function focusPoint(worldPt: Point, targetZoom = 1, durationMs = 360): void {
    cancelAnimation()
    const { width, height } = bounds.value
    if (!width || !height) return
    const clampedZoom = Math.min(maxZoom, Math.max(minZoom, targetZoom))
    const targetOffset: Point = {
      x: width / 2 - worldPt.x * clampedZoom,
      y: height / 2 - worldPt.y * clampedZoom,
    }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduced || durationMs <= 0) {
      zoom.value = clampedZoom
      offset.value = targetOffset
      return
    }
    const startZoom = zoom.value
    const startOffset = { ...offset.value }
    const startTime = performance.now()
    const logStart = Math.log(startZoom)
    const logEnd = Math.log(clampedZoom)
    // 以世界中心点做对数缩放插值，保持视觉缩放速率恒定流畅
    const startCenter = world({ x: width / 2, y: height / 2 })

    const step = (now: number) => {
      const rawT = Math.min(1, (now - startTime) / durationMs)
      const t = 1 - Math.pow(1 - rawT, 3)
      const curZoom = Math.exp(logStart + (logEnd - logStart) * t)
      const cx = startCenter.x + (worldPt.x - startCenter.x) * t
      const cy = startCenter.y + (worldPt.y - startCenter.y) * t
      zoom.value = curZoom
      offset.value =
        rawT >= 1
          ? targetOffset
          : {
              x: width / 2 - cx * curZoom + (startOffset.x - (width / 2 - startCenter.x * startZoom)) * (1 - t),
              y: height / 2 - cy * curZoom + (startOffset.y - (height / 2 - startCenter.y * startZoom)) * (1 - t),
            }
      if (rawT < 1) animFrame = requestAnimationFrame(step)
      else animFrame = 0
    }
    animFrame = requestAnimationFrame(step)
  }

  /** 计算所有节点卡片及其已展开预览框的联合世界包围盒。 */
  const extent = computed(() => {
    const cards = nodes()
    if (!cards.length) return { x: 0, y: 0, width: 480, height: 300 }
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    for (let i = 0; i < cards.length; i++) {
      const n = cards[i]!
      const pos = position(n)
      const meta = metaById.value.get(n.id)
      const w = meta?.width ?? 200
      const h = cardHeightFromCounts(meta?.outputs.length ?? 0, meta?.inputs.length ?? 0, metrics)
      const topY = meta?.previewEnabled ? previewPosition(n).y : pos.y
      if (pos.x < minX) minX = pos.x
      if (topY < minY) minY = topY
      if (pos.x + w > maxX) maxX = pos.x + w
      if (pos.y + h > maxY) maxY = pos.y + h
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  })

  /** 自适应缩放并居中显示整张节点图（同时计入实际 SVG `.wire-visible` 曲线边界；支持平滑动画过渡）。 */
  function fit(animate = false): void {
    cancelAnimation()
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
      fitMinZoom,
      Math.min(1.12, (width - 2 * marginX) / graphWidth, (usableHeight - 32) / graphHeight),
    )
    const targetZoom = Math.abs(1 - scale) < 0.07 ? Math.min(1, scale) : scale
    if (animate) {
      focusPoint({ x: (left + right) * 0.5, y: (top + bottom) * 0.5 }, targetZoom, 380)
      return
    }
    zoom.value = targetZoom
    offset.value = {
      x: (width - graphWidth * zoom.value) / 2 - left * zoom.value,
      y: (usableHeight - graphHeight * zoom.value) / 2 - top * zoom.value + 12,
    }
  }

  /** 处理画布滚轮事件：默认指针中心缩放，按住 Shift 平移。 */
  function wheel(event: WheelEvent): void {
    event.preventDefault()
    cancelAnimation()
    if (event.shiftKey) {
      offset.value = { x: offset.value.x - event.deltaY, y: offset.value.y - event.deltaX }
      return
    }
    setZoom(
      zoom.value * Math.exp(-Math.max(-180, Math.min(180, event.deltaY)) * 0.0018),
      local({ x: event.clientX, y: event.clientY }),
    )
  }

  onMounted(() => {
    if (surface.value) {
      observer = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect
        if (!rect?.width || !rect.height) return
        bounds.value = { width: rect.width, height: rect.height }
        fit()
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
    setZoom,
    focusPoint,
    cancelAnimation,
    fit,
    wheel,
    previewPosition,
    revealPreview,
    isRectVisible,
  }
}
