/**
 * 通用画布连线交互状态机组合式函数。
 * 统一管理端口点选/拖线起线、实时兼容端口变暗高亮、悬空预览连线、已选/悬停连线状态与错误提示。
 */

import { computed, onBeforeUnmount, ref, watch, type ComputedRef } from 'vue'
import type { CanvasAdapter, NodeRenderMeta } from '../adapter/CanvasAdapter'
import type { BaseGraph, BaseGraphEdge, BaseGraphNode, ConnectOutcome, PortRef } from '../core/GraphModel'
import { wirePath, type Point } from '../core/WirePath'
import { sameEdge, samePort, touches, type InputSourceRef } from './WireConnections'

/** 连线交互模块依赖的外部图状态与动作回调。 */
export interface CanvasWiringOptions<
  TNode extends BaseGraphNode = BaseGraphNode,
  TEdge extends BaseGraphEdge = BaseGraphEdge,
> {
  graph: () => BaseGraph<TNode, TEdge>
  metaById: ComputedRef<Map<string, NodeRenderMeta>>
  inputSources: ComputedRef<Map<string, Map<string, InputSourceRef<TNode>>>>
  adapter: () => Pick<CanvasAdapter<TNode>, 'resolvePortStyle'>
  anchor: (port: PortRef) => Point
  connect: (from: string, to: string, input: string, output?: string) => ConnectOutcome
  compatiblePorts: (pending: PortRef) => Set<string>
  onDisconnect: (to: string, input: string) => void
}

/** 端口交互状态类名集合。 */
export interface PortVisualStates {
  'port-pending': boolean
  'port-related': boolean
  'port-incompatible': boolean
}

function portKeyOf(port: PortRef): string {
  return port.input !== undefined ? `in:${port.id}:${port.input}` : `out:${port.id}:${port.output ?? ''}`
}

function portTypeFromMeta(meta: NodeRenderMeta | undefined, port: PortRef): string | undefined {
  if (!meta) return undefined
  return port.input === undefined
    ? meta.outputs.find(o => o.key === port.output)?.typeId
    : meta.inputs.find(i => !i.portless && i.key === port.input)?.typeId
}

/** 封装画布端口连线、断线与兼容提示的完整状态机。 */
export function useCanvasWiring<
  TNode extends BaseGraphNode,
  TEdge extends BaseGraphEdge,
>(options: CanvasWiringOptions<TNode, TEdge>) {
  const pending = ref<PortRef>()
  const portDown = ref<{ port: PortRef; client: Point; pointerId: number }>()
  const pointerAt = ref<Point>({ x: 0, y: 0 })
  const notice = ref('')
  const selectedWire = ref<TEdge>()
  const hoveredWire = ref<TEdge>()
  const hoveredPort = ref<PortRef>()
  const focusedPort = ref<PortRef>()
  let noticeTimer = 0

  /** 正在拖拽或等待配对的悬空连线几何与颜色。 */
  const looseWire = computed(() => {
    const port = pending.value
    if (!port) return undefined
    const type = portTypeFromMeta(options.metaById.value.get(port.id), port)
    if (!type) return undefined
    const a = options.anchor(port)
    return {
      type,
      stroke: options.adapter().resolvePortStyle(type).color,
      d: port.input !== undefined ? wirePath(pointerAt.value, a) : wirePath(a, pointerAt.value),
    }
  })

  const compatibleSet = computed(() => (pending.value ? options.compatiblePorts(pending.value) : null))
  const compatibleCount = computed(() => compatibleSet.value?.size ?? 0)

  function selectWire(edge: TEdge): void {
    selectedWire.value = { ...edge }
    pending.value = undefined
  }

  function clearWire(): void {
    pending.value = undefined
    selectedWire.value = undefined
    notice.value = ''
  }

  function showNotice(message: string): void {
    window.clearTimeout(noticeTimer)
    notice.value = message
    noticeTimer = window.setTimeout(() => {
      notice.value = ''
    }, 2600)
  }

  function portStates(port: PortRef): PortVisualStates {
    const active = pending.value
    const compat = compatibleSet.value
    const isOpposite = Boolean(active && (active.input !== undefined) !== (port.input !== undefined))
    const isIncompatible = Boolean(isOpposite && compat && !compat.has(portKeyOf(port)))
    return {
      'port-pending': samePort(active, port),
      'port-related': touches(port, selectedWire.value) || touches(port, hoveredWire.value),
      'port-incompatible': isIncompatible,
    }
  }

  /** 点选两端与拖线释放共用配对逻辑。 */
  function activatePort(port: PortRef): void {
    const start = pending.value
    selectedWire.value = undefined
    if (start && samePort(start, port)) {
      clearWire()
      return
    }
    if (start && (start.input !== undefined) !== (port.input !== undefined)) {
      const out = start.input !== undefined ? port : start
      const inp = start.input !== undefined ? start : port
      if (inp.input !== undefined) {
        const outcome = options.connect(out.id, inp.id, inp.input, out.output)
        if (outcome.ok) clearWire()
        else showNotice(outcome.message)
      }
      return
    }
    pending.value = port
    pointerAt.value = options.anchor(port)
    notice.value = ''
  }

  function startPort(event: PointerEvent, port: PortRef): void {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    activatePort(port)
    portDown.value = { port, client: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId }
  }

  function disconnect(to: string, input: string): void {
    options.onDisconnect(to, input)
    clearWire()
  }

  function updatePointerWorld(worldPt: Point): void {
    if (pending.value) pointerAt.value = worldPt
  }

  function finishPortPointer(event: PointerEvent, cancelled: boolean): void {
    const pressed = portDown.value
    if (!pressed || pressed.pointerId !== event.pointerId) return
    portDown.value = undefined
    if (cancelled) {
      clearWire()
      return
    }
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-port-node]')
    if (target && target.dataset.portNode) {
      const { portNode: id, input, output } = target.dataset
      const port: PortRef = input === undefined ? { id, output } : { id, input }
      if (!samePort(pressed.port, port)) activatePort(port)
    } else if (Math.hypot(event.clientX - pressed.client.x, event.clientY - pressed.client.y) > 6) {
      clearWire()
    }
  }

  function cancelPortPress(): void {
    portDown.value = undefined
  }

  watch(
    [options.metaById, options.inputSources],
    () => {
      const edges = options.graph().edges
      if (selectedWire.value && !edges.some(edge => sameEdge(selectedWire.value, edge))) {
        selectedWire.value = undefined
      }
      if (hoveredWire.value && !edges.some(edge => sameEdge(hoveredWire.value, edge))) {
        hoveredWire.value = undefined
      }
      if (pending.value) {
        const p = pending.value
        if (!portTypeFromMeta(options.metaById.value.get(p.id), p)) clearWire()
      }
    },
    { flush: 'post' },
  )

  onBeforeUnmount(() => window.clearTimeout(noticeTimer))

  return {
    pending,
    notice,
    selectedWire,
    hoveredWire,
    hoveredPort,
    focusedPort,
    looseWire,
    compatibleCount,
    selectWire,
    clearWire,
    portStates,
    activatePort,
    startPort,
    disconnect,
    updatePointerWorld,
    finishPortPointer,
    cancelPortPress,
  }
}
