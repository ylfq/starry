/**
 * 通用画布节点拖放（HTML5 Drag & Drop）组合式函数。
 * 外部节点库载荷解析全部委托给 `CanvasDragDropAdapter`，不耦合任何特定节点目录。
 *
 * 性能优化：
 * - `dropPreview` 仅保存幽灵卡片静态元数据（进入/离开画布各更新一次），避免每次 `dragover` 触发整张 `GraphCanvas` 与全部节点卡重渲染；
 * - 拖拽移动期间缓存画布容器边界矩形，并通过 `requestAnimationFrame` 直接写幽灵 DOM 节点的 `transform: translate3d(...)`，
 *   做到零强制回流、零 Vue 响应式重算、零卡片 diff。
 */

import { onBeforeUnmount, shallowRef, type Ref } from 'vue'
import type { CanvasDragDropAdapter, DragGhostPreview } from '../adapter/CanvasAdapter'
import { DEFAULT_LAYOUT_METRICS, type CanvasLayoutMetrics } from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'

/** 画布中投放幽灵卡片的静态展示元数据（位置由 GPU `transform` 直接驱动）。 */
export type DropPreview = DragGhostPreview

/** 封装通用外部拖入预览与落点提交逻辑。 */
export function useCanvasDrop(options: {
  surface: Ref<HTMLElement | undefined>
  ghostEl?: Ref<HTMLElement | undefined>
  offset: Ref<Point>
  zoom: Ref<number>
  local: (client: Point) => Point
  world: (pixel: Point) => Point
  adapter: () => CanvasDragDropAdapter | undefined
  metrics?: CanvasLayoutMetrics
  onDropNode: (kind: string, x: number, y: number, meta?: unknown) => void
}) {
  const dropPreview = shallowRef<DropPreview>()
  const headerHeight = (options.metrics ?? DEFAULT_LAYOUT_METRICS).headerHeight

  let cachedRect: DOMRect | null = null
  let pendingClientX = 0
  let pendingClientY = 0
  let positionRaf = 0
  let lastWorldX = 0
  let lastWorldY = 0

  function cancelPositionRaf(): void {
    if (positionRaf) {
      cancelAnimationFrame(positionRaf)
      positionRaf = 0
    }
  }

  function clientToWorldAnchor(clientX: number, clientY: number, width: number, useCachedRect: boolean): Point {
    const rect = useCachedRect && cachedRect ? cachedRect : (options.surface.value?.getBoundingClientRect() ?? null)
    const localX = clientX - (rect?.left ?? 0)
    const localY = clientY - (rect?.top ?? 0)
    const z = options.zoom.value || 1
    const off = options.offset.value
    const wx = (localX - off.x) / z
    const wy = (localY - off.y) / z
    return {
      x: Math.round(wx - width * 0.5),
      y: Math.round(wy - headerHeight * 0.5),
    }
  }

  function applyGhostTransform(x: number, y: number): void {
    lastWorldX = x
    lastWorldY = y
    const el = options.ghostEl?.value
    if (el) {
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`
    }
  }

  function flushGhostPosition(): void {
    positionRaf = 0
    const ghost = dropPreview.value
    if (!ghost) return
    const pos = clientToWorldAnchor(pendingClientX, pendingClientY, ghost.width, true)
    applyGhostTransform(pos.x, pos.y)
  }

  function scheduleGhostPosition(clientX: number, clientY: number): void {
    pendingClientX = clientX
    pendingClientY = clientY
    if (!positionRaf) {
      positionRaf = requestAnimationFrame(flushGhostPosition)
    }
  }

  function resolvePreviewMeta(event: DragEvent, dragDrop: CanvasDragDropAdapter): DropPreview {
    const ghost = dragDrop.peekPreview(event)
    return {
      kind: ghost?.kind ?? null,
      icon: ghost?.icon,
      label: ghost?.label ?? '放置节点',
      color: ghost?.color ?? '#8ed9bf',
      width: ghost?.width ?? 200,
      height: ghost?.height ?? 120,
    }
  }

  function onDragOver(event: DragEvent): void {
    const dragDrop = options.adapter()
    if (!dragDrop?.hasPayload(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'

    if (!dropPreview.value) {
      cachedRect = options.surface.value?.getBoundingClientRect() ?? null
      const meta = resolvePreviewMeta(event, dragDrop)
      const pos = clientToWorldAnchor(event.clientX, event.clientY, meta.width, true)
      lastWorldX = pos.x
      lastWorldY = pos.y
      dropPreview.value = meta
      // 首次挂载幽灵元素后于下一动画帧写入首帧 transform，确保落点准确无闪烁
      scheduleGhostPosition(event.clientX, event.clientY)
      return
    }

    scheduleGhostPosition(event.clientX, event.clientY)
  }

  function clearPreview(): void {
    cancelPositionRaf()
    cachedRect = null
    dropPreview.value = undefined
  }

  function onDragLeave(event: DragEvent): void {
    if (event.relatedTarget instanceof Node && options.surface.value?.contains(event.relatedTarget)) return
    clearPreview()
  }

  function onDrop(event: DragEvent): void {
    const dragDrop = options.adapter()
    if (!dragDrop?.hasPayload(event)) return
    event.preventDefault()
    const currentGhost = dropPreview.value ?? resolvePreviewMeta(event, dragDrop)
    const dropped = dragDrop.readDrop(event)
    const pt = options.world(options.local({ x: event.clientX, y: event.clientY }))
    const x = Math.round(pt.x - currentGhost.width * 0.5)
    const y = Math.round(pt.y - headerHeight * 0.5)
    clearPreview()
    dragDrop.clearDrag?.()
    if (!dropped) return
    options.surface.value?.focus({ preventScroll: true })
    options.onDropNode(dropped.kind, x, y, dropped.meta)
  }

  /** 返回幽灵卡片挂载时的初始 transform 字符串，避免首帧闪烁至原点 `(0, 0)`。 */
  function initialGhostTransform(): string {
    return `translate3d(${lastWorldX}px, ${lastWorldY}px, 0)`
  }

  onBeforeUnmount(cancelPositionRaf)

  return { dropPreview, initialGhostTransform, onDragOver, onDragLeave, onDrop, clearPreview }
}
