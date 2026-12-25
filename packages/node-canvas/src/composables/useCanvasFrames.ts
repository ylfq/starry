/**
 * 通用画布框架注释（Frame）拖动、八向缩放与几何归属联动组合式函数（零领域耦合）。
 *
 * 归属规则：不存储从属关系。开始拖动框架标题栏时，按几何中心点计算落在框内的节点与更小面积的嵌套子框架，
 * 拖动期间同步实时偏移，抬手时通过 `onCommitMove` 合并为单条撤销记录提交；按住 `Alt` 拖动时仅移动框架本身。
 */

import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import type { NodeRenderMeta } from '../adapter/CanvasAdapter'
import {
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  type BaseGraphNode,
  type CanvasFrame,
} from '../core/GraphModel'
import { DEFAULT_LAYOUT_METRICS, nodeDimensions, type CanvasLayoutMetrics } from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'

/** 八个方向的框架缩放手柄标识。 */
export type FrameResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

type FrameMoveSession = {
  kind: 'move'
  pointerId: number
  frameId: string
  startClient: Point
  frameOrigins: Map<string, Point>
  nodeOrigins: Map<string, Point>
  delta: Point
  moved: boolean
}

type FrameResizeSession = {
  kind: 'resize'
  pointerId: number
  frameId: string
  handle: FrameResizeHandle
  startClient: Point
  origin: { x: number; y: number; width: number; height: number }
  current: { x: number; y: number; width: number; height: number }
  moved: boolean
}

type FrameDragSession = FrameMoveSession | FrameResizeSession

export interface CanvasFramesOptions<TNode extends BaseGraphNode = BaseGraphNode> {
  surface: Ref<HTMLElement | undefined>
  zoom: Ref<number>
  frames: () => readonly CanvasFrame[]
  nodes: () => readonly TNode[]
  metaById: ComputedRef<Map<string, NodeRenderMeta>>
  metrics?: () => CanvasLayoutMetrics
  onSelectFrame: (id: string) => void
  onCommitMove: (
    frameUpdates: readonly { id: string; x: number; y: number }[],
    nodeUpdates: readonly { id: string; x: number; y: number }[],
  ) => void
  onCommitResize: (update: { id: string; x: number; y: number; width: number; height: number }) => void
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** 管理框架注释的拖拽联动、八向缩放及按面积降序的嵌套层级排序。 */
export function useCanvasFrames<TNode extends BaseGraphNode>(options: CanvasFramesOptions<TNode>) {
  const session = ref<FrameDragSession>()

  /** 按面积从大到小排序渲染，确保嵌套时面积更小的内层框架叠在上方。 */
  const sortedFrames = computed<readonly CanvasFrame[]>(() => {
    const list = options.frames()
    if (list.length <= 1) return list
    return [...list].sort((a, b) => b.width * b.height - a.width * a.height)
  })

  function frameRect(frame: CanvasFrame): { x: number; y: number; width: number; height: number } {
    const active = session.value
    if (active?.kind === 'move') {
      const origin = active.frameOrigins.get(frame.id)
      if (origin) {
        return {
          x: round2(origin.x + active.delta.x),
          y: round2(origin.y + active.delta.y),
          width: frame.width,
          height: frame.height,
        }
      }
    } else if (active?.kind === 'resize' && active.frameId === frame.id) {
      return active.current
    }
    return { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
  }

  /** 若节点当前随框架一起拖动，返回其实时世界坐标；否则返回 `null`。 */
  function draggedNodePosition(nodeId: string): Point | null {
    const active = session.value
    if (active?.kind !== 'move') return null
    const origin = active.nodeOrigins.get(nodeId)
    if (!origin) return null
    return {
      x: round2(origin.x + active.delta.x),
      y: round2(origin.y + active.delta.y),
    }
  }

  function isMovingNodeWithFrame(nodeId: string): boolean {
    return session.value?.kind === 'move' && session.value.nodeOrigins.has(nodeId)
  }

  function isDraggingFrame(frameId: string): boolean {
    const active = session.value
    if (!active) return false
    if (active.kind === 'move') return active.frameOrigins.has(frameId)
    return active.frameId === frameId
  }

  function beginMoveFrame(event: PointerEvent, frame: CanvasFrame): void {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    options.onSelectFrame(frame.id)

    const frameOrigins = new Map<string, Point>([[frame.id, { x: frame.x, y: frame.y }]])
    const nodeOrigins = new Map<string, Point>()

    // 按住 Alt 拖动标题栏时仅移动框架本身，不带动框内节点与子框架
    if (!event.altKey) {
      const left = frame.x
      const top = frame.y
      const right = frame.x + frame.width
      const bottom = frame.y + frame.height
      const parentArea = frame.width * frame.height
      const metrics = options.metrics?.() ?? DEFAULT_LAYOUT_METRICS

      for (const node of options.nodes()) {
        const dim = nodeDimensions(options.metaById.value.get(node.id), metrics)
        const cx = node.x + dim.width * 0.5
        const cy = node.y + dim.height * 0.5
        if (cx >= left && cx <= right && cy >= top && cy <= bottom) {
          nodeOrigins.set(node.id, { x: node.x, y: node.y })
        }
      }

      for (const other of options.frames()) {
        if (other.id === frame.id) continue
        if (other.width * other.height >= parentArea) continue
        const cx = other.x + other.width * 0.5
        const cy = other.y + other.height * 0.5
        if (cx >= left && cx <= right && cy >= top && cy <= bottom) {
          frameOrigins.set(other.id, { x: other.x, y: other.y })
        }
      }
    }

    session.value = {
      kind: 'move',
      pointerId: event.pointerId,
      frameId: frame.id,
      startClient: { x: event.clientX, y: event.clientY },
      frameOrigins,
      nodeOrigins,
      delta: { x: 0, y: 0 },
      moved: false,
    }
    options.surface.value?.setPointerCapture(event.pointerId)
  }

  function beginResizeFrame(event: PointerEvent, frame: CanvasFrame, handle: FrameResizeHandle): void {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    options.onSelectFrame(frame.id)

    const origin = { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
    session.value = {
      kind: 'resize',
      pointerId: event.pointerId,
      frameId: frame.id,
      handle,
      startClient: { x: event.clientX, y: event.clientY },
      origin,
      current: { ...origin },
      moved: false,
    }
    options.surface.value?.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: PointerEvent): void {
    const active = session.value
    if (!active || active.pointerId !== event.pointerId) return
    const z = options.zoom.value || 1
    const dx = (event.clientX - active.startClient.x) / z
    const dy = (event.clientY - active.startClient.y) / z

    if (!active.moved) {
      if (Math.hypot(event.clientX - active.startClient.x, event.clientY - active.startClient.y) < 2.5) return
      active.moved = true
    }

    if (active.kind === 'move') {
      active.delta = { x: dx, y: dy }
      return
    }

    const { origin, handle } = active
    let x = origin.x
    let y = origin.y
    let w = origin.width
    let h = origin.height

    if (handle.includes('e')) {
      w = Math.max(FRAME_MIN_WIDTH, origin.width + dx)
    }
    if (handle.includes('s')) {
      h = Math.max(FRAME_MIN_HEIGHT, origin.height + dy)
    }
    if (handle.includes('w')) {
      const nextW = Math.max(FRAME_MIN_WIDTH, origin.width - dx)
      x = origin.x + (origin.width - nextW)
      w = nextW
    }
    if (handle.includes('n')) {
      const nextH = Math.max(FRAME_MIN_HEIGHT, origin.height - dy)
      y = origin.y + (origin.height - nextH)
      h = nextH
    }

    active.current = {
      x: round2(x),
      y: round2(y),
      width: round2(w),
      height: round2(h),
    }
  }

  function endPointer(event: PointerEvent, cancelled = false): void {
    const active = session.value
    if (!active || active.pointerId !== event.pointerId) return
    session.value = undefined
    if (cancelled || !active.moved) return

    if (active.kind === 'move') {
      if (active.delta.x === 0 && active.delta.y === 0) return
      const frameUpdates = [...active.frameOrigins].map(([id, origin]) => ({
        id,
        x: round2(origin.x + active.delta.x),
        y: round2(origin.y + active.delta.y),
      }))
      const nodeUpdates = [...active.nodeOrigins].map(([id, origin]) => ({
        id,
        x: round2(origin.x + active.delta.x),
        y: round2(origin.y + active.delta.y),
      }))
      options.onCommitMove(frameUpdates, nodeUpdates)
      return
    }

    options.onCommitResize({
      id: active.frameId,
      ...active.current,
    })
  }

  function cancelPointer(event: PointerEvent): void {
    endPointer(event, true)
  }

  function onBlur(): void {
    session.value = undefined
  }

  onMounted(() => {
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', endPointer)
    window.addEventListener('pointercancel', cancelPointer)
    window.addEventListener('blur', onBlur)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', endPointer)
    window.removeEventListener('pointercancel', cancelPointer)
    window.removeEventListener('blur', onBlur)
  })

  return {
    sortedFrames,
    frameRect,
    draggedNodePosition,
    isMovingNodeWithFrame,
    isDraggingFrame,
    beginMoveFrame,
    beginResizeFrame,
  }
}
