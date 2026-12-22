/**
 * 通用画布指针拖拽、平移、节点成组移动、框选与全局窗口事件组合式函数。
 */

import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import type { NodeRenderMeta } from '../adapter/CanvasAdapter'
import type { BaseGraphNode } from '../core/GraphModel'
import {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'
import type { ViewportController } from './useViewport'

type PanDrag = {
  kind: 'pan'
  pointerId: number
  start: Point
  origin: Point
}

type NodesDrag = {
  kind: 'nodes'
  pointerId: number
  start: Point
  origins: Map<string, Point>
  delta: Point
  clickedId: string
  narrowOnClick: boolean
  moved: boolean
}

type MarqueeDrag = {
  kind: 'marquee'
  pointerId: number
  startLocal: Point
  currentLocal: Point
  startWorld: Point
  currentWorld: Point
  additive: boolean
  initialIds: Set<string>
  moved: boolean
}

/** 当前进行中的画布拖拽模式。 */
export type CanvasDrag = PanDrag | NodesDrag | MarqueeDrag

/** 画布拖拽状态机依赖的外部上下文与事件回调。 */
export interface CanvasDragOptions<TNode extends BaseGraphNode = BaseGraphNode> {
  surface: Ref<HTMLElement | undefined>
  viewport: ViewportController<TNode>
  nodes: () => readonly TNode[]
  nodesById: ComputedRef<Map<string, TNode>>
  metaById: ComputedRef<Map<string, NodeRenderMeta>>
  selectedIds: () => ReadonlySet<string>
  metrics?: CanvasLayoutMetrics
  panOnDrag?: () => boolean
  /** 当前是否处于悬空连线态；非连线态跳过 `pointermove` 中的 `getBoundingClientRect()`，避免拖动节点时强制同步回流。 */
  isWiring?: () => boolean
  onSelect: (id: string) => void
  onSelectMany: (ids: readonly string[], primary?: string) => void
  onMoveMany: (updates: readonly { id: string; x: number; y: number }[]) => void
  onClearWire: () => void
  onWirePointerMove: (worldPt: Point) => void
  onWirePointerEnd: (event: PointerEvent, cancelled: boolean) => void
  onDeleteKey: (target: Element | undefined) => boolean
  onWindowBlur: () => void
}

function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) if (!b.has(id)) return false
  return true
}

/** 管理画布平移、成组拖拽、框选以及全局指针/键盘/失焦监听。 */
export function useCanvasDrag<TNode extends BaseGraphNode>(options: CanvasDragOptions<TNode>) {
  const tool = ref<'pointer' | 'hand'>('pointer')
  const spaceDown = ref(false)
  const drag = ref<CanvasDrag>()
  const metrics = options.metrics ?? DEFAULT_LAYOUT_METRICS

  /** 统一拖拽实时渲染与抬手提交的坐标精度（保留两位小数），避免释放鼠标时因整像素取整产生跳变。 */
  function movedPoint(origin: Point, delta: Point): Point {
    return {
      x: Math.round((origin.x + delta.x) * 100) / 100,
      y: Math.round((origin.y + delta.y) * 100) / 100,
    }
  }

  function applyNodeDragClient(active: NodesDrag, client: Point): void {
    if (!active.moved) {
      if (Math.hypot(client.x - active.start.x, client.y - active.start.y) < 3) return
      active.moved = true
    }
    const z = options.viewport.zoom.value || 1
    active.delta = {
      x: (client.x - active.start.x) / z,
      y: (client.y - active.start.y) / z,
    }
  }

  /** 读取节点在当前帧的渲染世界坐标（与抬手提交共用同一量化公式，保证释放瞬间零位移）。 */
  function position(node: TNode): Point {
    const active = drag.value
    if (active?.kind === 'nodes') {
      const origin = active.origins.get(node.id)
      if (origin) return movedPoint(origin, active.delta)
    }
    return node
  }

  /** 判断指定节点当前是否正处于拖拽移动中。 */
  function isMovingNode(id: string): boolean {
    return drag.value?.kind === 'nodes' && drag.value.origins.has(id)
  }

  /** 框选矩形的视口内联定位样式（采用 GPU `translate3d` 避免框选拖拽期触发额外布局偏移）。 */
  const marqueeStyle = computed(() => {
    const active = drag.value
    if (active?.kind !== 'marquee' || !active.moved) return null
    const left = Math.min(active.startLocal.x, active.currentLocal.x)
    const top = Math.min(active.startLocal.y, active.currentLocal.y)
    const width = Math.abs(active.currentLocal.x - active.startLocal.x)
    const height = Math.abs(active.currentLocal.y - active.startLocal.y)
    return {
      transform: `translate3d(${left}px, ${top}px, 0)`,
      width: `${width}px`,
      height: `${height}px`,
    }
  })

  /** 响应画布空白处或节点卡片上的 `pointerdown`，分派至平移、成组移动或框选。 */
  function beginDrag(event: PointerEvent, node?: TNode): void {
    if (event.button !== 0 && event.button !== 1) return
    const element = event.target
    if (!(element instanceof Element)) return

    if (event.button === 1) {
      if (element.closest('.canvas-tools')) return
      if (document.activeElement instanceof HTMLElement && document.activeElement !== options.surface.value) {
        document.activeElement.blur()
      }
      drag.value = {
        kind: 'pan',
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        origin: options.viewport.beginPan(),
      }
      options.surface.value?.setPointerCapture(event.pointerId)
      event.preventDefault()
      return
    }

    if (element.closest('button, input, textarea, select, .param-slot, .wire-hit, .canvas-tools')) return
    if (document.activeElement instanceof HTMLElement && document.activeElement !== options.surface.value) {
      document.activeElement.blur()
    }
    options.onClearWire()

    if (tool.value === 'hand' || spaceDown.value || (!node && options.panOnDrag?.())) {
      drag.value = {
        kind: 'pan',
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        origin: options.viewport.beginPan(),
      }
      options.surface.value?.setPointerCapture(event.pointerId)
      event.preventDefault()
      return
    }

    const currentSelectedIds = options.selectedIds()

    if (node) {
      if (event.shiftKey) {
        const next = new Set(currentSelectedIds)
        if (next.has(node.id)) {
          next.delete(node.id)
          options.onSelectMany([...next])
        } else {
          next.add(node.id)
          options.onSelectMany([...next], node.id)
        }
        event.preventDefault()
        return
      }
      const alreadyInMulti = currentSelectedIds.has(node.id) && currentSelectedIds.size > 1
      if (!alreadyInMulti) options.onSelect(node.id)
      const movingIds = alreadyInMulti ? [...currentSelectedIds] : [node.id]
      const origins = new Map<string, Point>()
      for (const id of movingIds) {
        const target = options.nodesById.value.get(id)
        if (target) origins.set(id, { x: target.x, y: target.y })
      }
      drag.value = {
        kind: 'nodes',
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        origins,
        delta: { x: 0, y: 0 },
        clickedId: node.id,
        narrowOnClick: alreadyInMulti,
        moved: false,
      }
      options.surface.value?.setPointerCapture(event.pointerId)
      event.preventDefault()
      return
    }

    const startLocal = options.viewport.local({ x: event.clientX, y: event.clientY })
    const startWorld = options.viewport.world(startLocal)
    drag.value = {
      kind: 'marquee',
      pointerId: event.pointerId,
      startLocal,
      currentLocal: startLocal,
      startWorld,
      currentWorld: startWorld,
      additive: event.shiftKey,
      initialIds: new Set(currentSelectedIds),
      moved: false,
    }
    options.surface.value?.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function movePointer(event: PointerEvent): void {
    const client = { x: event.clientX, y: event.clientY }
    if (!options.isWiring || options.isWiring()) {
      options.onWirePointerMove(options.viewport.world(options.viewport.local(client)))
    }
    const active = drag.value
    if (!active || active.pointerId !== event.pointerId) return

    if (active.kind === 'pan') {
      options.viewport.panTo(
        {
          x: active.origin.x + (client.x - active.start.x),
          y: active.origin.y + (client.y - active.start.y),
        },
        true,
      )
      return
    }

    if (active.kind === 'nodes') {
      // 浏览器已按刷新率合并 pointermove；直接同步更新可消除额外 1 帧 rAF 延迟导致的抬手追赶跳变
      applyNodeDragClient(active, client)
      return
    }

    const currentLocal = options.viewport.local(client)
    const currentWorld = options.viewport.world(currentLocal)
    active.currentLocal = currentLocal
    active.currentWorld = currentWorld
    if (!active.moved && Math.hypot(currentLocal.x - active.startLocal.x, currentLocal.y - active.startLocal.y) >= 3) {
      active.moved = true
    }
    if (!active.moved) return

    const minX = Math.min(active.startWorld.x, currentWorld.x)
    const maxX = Math.max(active.startWorld.x, currentWorld.x)
    const minY = Math.min(active.startWorld.y, currentWorld.y)
    const maxY = Math.max(active.startWorld.y, currentWorld.y)
    const next = active.additive ? new Set(active.initialIds) : new Set<string>()
    const list = options.nodes()
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!
      const meta = options.metaById.value.get(node.id)
      const w = meta?.width ?? 200
      const h = cardHeightFromCounts(meta?.outputs.length ?? 0, meta?.inputs.length ?? 0, metrics)
      if (node.x + w >= minX && node.x <= maxX && node.y + h >= minY && node.y <= maxY) {
        next.add(node.id)
      }
    }
    if (!sameIdSet(next, options.selectedIds())) {
      options.onSelectMany([...next])
    }
  }

  function endPointer(event: PointerEvent, cancelled = false): void {
    const active = drag.value
    if (active?.pointerId === event.pointerId) {
      if (!cancelled) {
        if (active.kind === 'nodes') {
          if (active.moved && (active.delta.x !== 0 || active.delta.y !== 0)) {
            const updates = [...active.origins].map(([id, origin]) => ({
              id,
              ...movedPoint(origin, active.delta),
            }))
            options.onMoveMany(updates)
          } else if (!active.moved && active.narrowOnClick) {
            options.onSelect(active.clickedId)
          }
        } else if (active.kind === 'marquee' && !active.moved && !active.additive && options.selectedIds().size > 0) {
          options.onSelectMany([])
        }
      }
      drag.value = undefined
    }
    options.onWirePointerEnd(event, cancelled)
  }

  function cancelPointer(event: PointerEvent): void {
    endPointer(event, true)
  }

  function keydown(event: KeyboardEvent): void {
    const target = event.target instanceof Element ? event.target : undefined
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
    if (event.key === 'Escape') {
      options.onClearWire()
      drag.value = undefined
    }
    if (!options.surface.value?.contains(document.activeElement) && !options.surface.value?.matches(':hover')) return
    if (event.code === 'Space' && !target?.closest('button, [role="spinbutton"], .param-slot')) {
      event.preventDefault()
      spaceDown.value = true
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (options.onDeleteKey(target)) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
  }

  function keyup(event: KeyboardEvent): void {
    if (event.code === 'Space') spaceDown.value = false
  }

  function windowBlur(): void {
    spaceDown.value = false
    drag.value = undefined
    options.onWindowBlur()
  }

  onMounted(() => {
    window.addEventListener('pointermove', movePointer)
    window.addEventListener('pointerup', endPointer)
    window.addEventListener('pointercancel', cancelPointer)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('keyup', keyup)
    window.addEventListener('blur', windowBlur)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pointermove', movePointer)
    window.removeEventListener('pointerup', endPointer)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('keydown', keydown, true)
    window.removeEventListener('keyup', keyup)
    window.removeEventListener('blur', windowBlur)
  })

  return {
    tool,
    spaceDown,
    drag,
    position,
    isMovingNode,
    marqueeStyle,
    beginDrag,
  }
}
