/**
 * 通用画布节点拖放（HTML5 Drag & Drop）组合式函数。
 * 外部节点库载荷解析全部委托给 `CanvasDragDropAdapter`，不耦合任何特定节点目录。
 */

import { ref, type Ref } from 'vue'
import type { CanvasDragDropAdapter, DragGhostPreview } from '../adapter/CanvasAdapter'
import { DEFAULT_LAYOUT_METRICS, type CanvasLayoutMetrics } from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'

/** 画布中实时跟随指针的投放幽灵卡片数据。 */
export interface DropPreview extends DragGhostPreview {
  readonly x: number
  readonly y: number
}

/** 封装通用外部拖入预览与落点提交逻辑。 */
export function useCanvasDrop(options: {
  surface: Ref<HTMLElement | undefined>
  local: (client: Point) => Point
  world: (pixel: Point) => Point
  adapter: () => CanvasDragDropAdapter | undefined
  metrics?: CanvasLayoutMetrics
  onDropNode: (kind: string, x: number, y: number, meta?: unknown) => void
}) {
  const dropPreview = ref<DropPreview>()
  const headerHeight = (options.metrics ?? DEFAULT_LAYOUT_METRICS).headerHeight

  function computeDropTarget(event: DragEvent, ghost: DragGhostPreview | null): DropPreview {
    const pt = options.world(options.local({ x: event.clientX, y: event.clientY }))
    const width = ghost?.width ?? 200
    const height = ghost?.height ?? 120
    return {
      kind: ghost?.kind ?? null,
      icon: ghost?.icon,
      label: ghost?.label ?? '放置节点',
      color: ghost?.color ?? '#8ed9bf',
      width,
      height,
      x: Math.round(pt.x - width / 2),
      y: Math.round(pt.y - headerHeight / 2),
    }
  }

  function onDragOver(event: DragEvent): void {
    const dragDrop = options.adapter()
    if (!dragDrop?.hasPayload(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dropPreview.value = computeDropTarget(event, dragDrop.peekPreview(event))
  }

  function onDragLeave(event: DragEvent): void {
    if (event.relatedTarget instanceof Node && options.surface.value?.contains(event.relatedTarget)) return
    dropPreview.value = undefined
  }

  function onDrop(event: DragEvent): void {
    const dragDrop = options.adapter()
    if (!dragDrop?.hasPayload(event)) return
    event.preventDefault()
    const ghost = dragDrop.peekPreview(event)
    const dropped = dragDrop.readDrop(event)
    const target = computeDropTarget(event, ghost)
    dropPreview.value = undefined
    dragDrop.clearDrag?.()
    if (!dropped) return
    options.surface.value?.focus({ preventScroll: true })
    options.onDropNode(dropped.kind, target.x, target.y, dropped.meta)
  }

  function clearPreview(): void {
    dropPreview.value = undefined
  }

  return { dropPreview, onDragOver, onDragLeave, onDrop, clearPreview }
}
