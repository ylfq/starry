<script lang="ts">
/**
 * 通用节点画布模块级共享状态：
 * 同一文档内的所有画布共用 SVG 渐变标识命名空间，因此为每个画布实例分配独立递增前缀，避免 `<linearGradient id>` 冲突。
 */
let nextWireScope = 0
</script>

<script setup lang="ts" generic="TNode extends BaseGraphNode = BaseGraphNode, TEdge extends BaseGraphEdge = BaseGraphEdge">
/**
 * 通用节点图可视化编辑画布容器（零 WGSL / WebGPU 领域依赖）。
 * 组合视口平移缩放、连线状态机、拖拽框选与外部拖放四个通用组合式函数，
 * 并通过 `CanvasAdapter` 与具名插槽（`#node-preview` / `#node-icon` / `#output-meta` / `#param-field`）
 * 接入宿主编辑器的预览表面、参数控件与领域装饰。
 */

import { computed, nextTick, ref, watch } from 'vue'
import type { CanvasAdapter, NodeRenderMeta } from '../adapter/CanvasAdapter'
import { useCanvasDrag } from '../composables/useCanvasDrag'
import { useCanvasDrop } from '../composables/useCanvasDrop'
import { useCanvasFrames } from '../composables/useCanvasFrames'
import { useCanvasWiring } from '../composables/useCanvasWiring'
import { useDotGrid } from '../composables/useDotGrid'
import { useViewport } from '../composables/useViewport'
import { describeWires, indexConnections } from '../composables/WireConnections'
import type { BaseGraph, BaseGraphEdge, BaseGraphNode, CanvasFrame, ConnectOutcome, PortRef } from '../core/GraphModel'
import {
  DEFAULT_LAYOUT_METRICS,
  computePortAnchor,
  nodeDimensions,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import { boundsIntersect, type Point, type WorldBounds } from '../core/WirePath'
import CanvasIcon from './CanvasIcon.vue'
import CanvasNodeCard from './CanvasNodeCard.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import CanvasWireLayer from './CanvasWireLayer.vue'
import FrameLayer from './FrameLayer.vue'

const props = defineProps<{
  graph: BaseGraph<TNode, TEdge>
  adapter: CanvasAdapter<TNode>
  selected: string
  selectedIds: ReadonlySet<string>
  /** 可选画布框架注释列表（永远位于连线与节点下方）。 */
  frames?: readonly CanvasFrame[]
  /** 当前选中的框架注释 ID。 */
  selectedFrameId?: string
  connect: (from: string, to: string, input: string, output?: string) => ConnectOutcome
  compatiblePorts: (pending: PortRef) => Set<string>
  metrics?: CanvasLayoutMetrics
  /** 允许的最小缩放倍率（默认 0.15；宿主可下调以接入低缩放 LOD 叠加层）。 */
  minZoom?: number
  /** 世界节点与连线层的整体不透明度（0..1，用于 LOD 平滑淡出）。 */
  worldOpacity?: number
  /** 为真时左键拖拽空白画布直接平移而非框选（适用于宏观漫游模式）。 */
  panOnDrag?: boolean
  /** 为真时禁用空白双击触发 `add` 事件。 */
  disableDblclickAdd?: boolean
}>()

const emit = defineEmits<{
  select: [id: string]
  'select-many': [ids: readonly string[], primary?: string]
  move: [id: string, x: number, y: number]
  'move-many': [updates: readonly { id: string; x: number; y: number }[]]
  disconnect: [to: string, input: string]
  'insert-reroute': [edge: TEdge, worldPoint: Point]
  'select-frame': [id: string]
  'rename-frame': [id: string, title: string]
  'move-frame-with-nodes': [
    frameUpdates: readonly { id: string; x: number; y: number }[],
    nodeUpdates: readonly { id: string; x: number; y: number }[],
  ]
  'resize-frame': [update: { id: string; x: number; y: number; width: number; height: number }]
  'toggle-preview': [id: string]
  add: []
  'drop-node': [kind: string, x: number, y: number, meta?: unknown]
  'viewport-change': [state: { bounds: { width: number; height: number }; offset: Point; zoom: number }]
  /** 显式适应画布前通知宿主，供叠加视图退出。 */
  fit: []
}>()

const surface = ref<HTMLElement>()
const dropGhostEl = ref<HTMLElement>()
const gridCanvas = ref<HTMLCanvasElement>()
const mono = "'IBM Plex Mono', Consolas, monospace"
const gradientPrefix = 'graph-wire-' + ++nextWireScope
const layoutMetrics = computed(() => props.metrics ?? DEFAULT_LAYOUT_METRICS)

// ==================== 节点元数据与连线索引 ====================

const nodesById = computed(() => {
  const map = new Map<string, TNode>()
  for (let i = 0; i < props.graph.nodes.length; i++) {
    const n = props.graph.nodes[i]!
    map.set(n.id, n)
  }
  return map
})

const metaById = computed(() => {
  const map = new Map<string, NodeRenderMeta>()
  for (let i = 0; i < props.graph.nodes.length; i++) {
    const n = props.graph.nodes[i]!
    map.set(n.id, props.adapter.resolveNodeMeta(n))
  }
  return map
})

const connections = computed(() => indexConnections(props.graph.edges, nodesById.value))
const inputSources = computed(() => connections.value.inputs)
const connectedOutputs = computed(() => connections.value.outputs)

// ==================== 视口导航与交互状态机装配 ====================

/** 拖拽期间由 `useCanvasDrag` 注入实时临时位移读取器，避免每帧触发全图数据变更。 */
let positionOfNode: (node: TNode) => Point = node => node
const viewport = useViewport(
  surface,
  () => props.graph.nodes,
  metaById,
  node => positionOfNode(node),
  () => layoutMetrics.value,
  () => ({
    ...(props.minZoom !== undefined ? { minZoom: props.minZoom } : {}),
    fitMinZoom: 0.24,
  }),
  () => props.frames ?? [],
)

function anchor(port: PortRef): Point {
  const node = nodesById.value.get(port.id)
  const meta = metaById.value.get(port.id)
  return node && meta ? computePortAnchor(meta, positionOfNode(node), port, layoutMetrics.value) : { x: 0, y: 0 }
}

const wiring = useCanvasWiring({
  graph: () => props.graph,
  metaById,
  inputSources,
  adapter: () => props.adapter,
  anchor,
  connect: (from, to, input, output) => props.connect(from, to, input, output),
  compatiblePorts: pending => props.compatiblePorts(pending),
  onDisconnect: (to, input) => emit('disconnect', to, input),
})

const drop = useCanvasDrop({
  surface,
  ghostEl: dropGhostEl,
  offset: viewport.offset,
  zoom: viewport.zoom,
  adapter: () => props.adapter.dragDrop,
  metrics: () => layoutMetrics.value,
  onDropNode: (kind, x, y, meta) => emit('drop-node', kind, x, y, meta),
})

const dragCtrl = useCanvasDrag({
  surface,
  viewport,
  nodes: () => props.graph.nodes,
  nodesById,
  metaById,
  selectedIds: () => props.selectedIds,
  metrics: () => layoutMetrics.value,
  panOnDrag: () => Boolean(props.panOnDrag),
  isWiring: () => Boolean(wiring.pending.value),
  onSelect: id => emit('select', id),
  onSelectMany: (ids, primary) => emit('select-many', ids, primary),
  onMoveMany: updates => emit('move-many', updates),
  onClearWire: wiring.clearWire,
  onWirePointerMove: wiring.updatePointerWorld,
  onWirePointerEnd: wiring.finishPortPointer,
  onDeleteKey: target => {
    const input = target?.closest<HTMLElement>('.input-port')
    const targetWire =
      wiring.selectedWire.value ??
      (input?.dataset.input && input.dataset.portNode
        ? { to: input.dataset.portNode, input: input.dataset.input }
        : undefined)
    if (!targetWire) return false
    wiring.disconnect(targetWire.to, targetWire.input)
    return true
  },
  onWindowBlur: () => {
    wiring.cancelPortPress()
    drop.clearPreview()
  },
})

const frameCtrl = useCanvasFrames({
  surface,
  zoom: viewport.zoom,
  frames: () => props.frames ?? [],
  nodes: () => props.graph.nodes,
  metaById,
  metrics: () => layoutMetrics.value,
  onSelectFrame: id => emit('select-frame', id),
  onCommitMove: (frameUpdates, nodeUpdates) => emit('move-frame-with-nodes', frameUpdates, nodeUpdates),
  onCommitResize: update => emit('resize-frame', update),
})

positionOfNode = node => frameCtrl.draggedNodePosition(node.id) ?? dragCtrl.position(node)

function onInsertReroute(edge: TEdge, clientPoint: Point): void {
  const worldPt = viewport.world(viewport.local(clientPoint))
  emit('insert-reroute', edge, worldPt)
}

watch(
  [viewport.bounds, viewport.offset, viewport.zoom],
  ([bounds, offset, zoom]) => {
    emit('viewport-change', { bounds, offset, zoom })
  },
  { flush: 'post' },
)

function fit(animate = false): void {
  emit('fit')
  viewport.fit(animate)
}

defineExpose({
  fit,
  centerPoint: viewport.centerPoint,
  setZoom: viewport.setZoom,
  focusPoint: viewport.focusPoint,
  bounds: viewport.bounds,
  offset: viewport.offset,
  zoom: viewport.zoom,
  previewPosition: viewport.previewPosition,
  isRectVisible: viewport.isRectVisible,
})

const effectiveWorldOpacity = computed(() =>
  props.worldOpacity === undefined ? 1 : Math.max(0, Math.min(1, props.worldOpacity)),
)
const worldInteractive = computed(() => effectiveWorldOpacity.value > 0.12)

const { layers: dotGridLayers } = useDotGrid({
  canvas: gridCanvas,
  bounds: viewport.bounds,
  offset: viewport.offset,
  zoom: viewport.zoom,
  opacity: effectiveWorldOpacity,
})

/** 视口裁剪挂载/卸载滞回边距（世界坐标像素）：卸载边距大于挂载边距，避免平移边界处缩略图 DOM 抖动。 */
const NODE_MOUNT_MARGIN_WORLD = 300
const NODE_UNMOUNT_MARGIN_WORLD = 480
const WIRE_CULL_MARGIN_WORLD = 300

const worldViewportBounds = computed<WorldBounds | undefined>(() => {
  const { width, height } = viewport.bounds.value
  const z = viewport.zoom.value
  if (width <= 0 || height <= 0 || z <= 0) return undefined
  const off = viewport.offset.value
  return {
    minX: -off.x / z,
    minY: -off.y / z,
    maxX: (width - off.x) / z,
    maxY: (height - off.y) / z,
  }
})

function expandBounds(b: WorldBounds, margin: number): WorldBounds {
  return {
    minX: b.minX - margin,
    minY: b.minY - margin,
    maxX: b.maxX + margin,
    maxY: b.maxY + margin,
  }
}

const mountedNodeIds = new Set<string>()

const visibleNodes = computed<readonly TNode[]>(() => {
  const nodes = props.graph.nodes
  const vp = worldViewportBounds.value
  if (!vp) {
    // 首次尺寸测量前避免大图一次性挂满数千节点 DOM
    const cap = nodes.length <= 200 ? nodes : nodes.slice(0, 200)
    mountedNodeIds.clear()
    for (let i = 0; i < cap.length; i++) mountedNodeIds.add(cap[i]!.id)
    return cap
  }

  const mountRect = expandBounds(vp, NODE_MOUNT_MARGIN_WORLD)
  const unmountRect = expandBounds(vp, NODE_UNMOUNT_MARGIN_WORLD)
  const metrics = layoutMetrics.value
  const pendingNodeId = wiring.pending.value?.id
  const nextMounted = new Set<string>()
  const result: TNode[] = []

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!
    const meta = metaById.value.get(node.id)
    if (!meta) continue

    const pinned =
      node.id === props.selected ||
      props.selectedIds.has(node.id) ||
      dragCtrl.isMovingNode(node.id) ||
      frameCtrl.isMovingNodeWithFrame(node.id) ||
      node.id === pendingNodeId

    if (pinned) {
      nextMounted.add(node.id)
      result.push(node)
      continue
    }

    const pos = positionOfNode(node)
    const { width: cardW, height: cardH } = nodeDimensions(meta, metrics)
    const topY = meta.previewEnabled ? pos.y - metrics.previewGap - metrics.previewSize : pos.y
    const nodeRect: WorldBounds = {
      minX: pos.x,
      minY: topY,
      maxX: pos.x + cardW,
      maxY: pos.y + cardH,
    }
    const testRect = mountedNodeIds.has(node.id) ? unmountRect : mountRect
    if (boundsIntersect(nodeRect, testRect)) {
      nextMounted.add(node.id)
      result.push(node)
    }
  }

  mountedNodeIds.clear()
  for (const id of nextMounted) mountedNodeIds.add(id)
  return result
})

const wireCullBounds = computed<WorldBounds | undefined>(() => {
  const vp = worldViewportBounds.value
  return vp ? expandBounds(vp, WIRE_CULL_MARGIN_WORLD) : undefined
})

const wires = computed(() =>
  describeWires(
    props.graph.edges,
    metaById.value,
    props.adapter,
    anchor,
    gradientPrefix,
    wireCullBounds.value,
    wiring.selectedWire.value,
  ),
)
const blendedWires = computed(() => wires.value.filter(wire => wire.gradientId))

function selectForEdit(node: TNode): void {
  if (props.selected !== node.id) emit('select', node.id)
}

async function togglePreview(node: TNode): Promise<void> {
  const opening = !metaById.value.get(node.id)?.previewEnabled
  emit('toggle-preview', node.id)
  if (!opening) return
  await nextTick()
  const current = nodesById.value.get(node.id)
  if (current && metaById.value.get(current.id)?.previewEnabled) {
    viewport.revealPreview(current)
  }
}

function nudgeNode(node: TNode, dx: number, dy: number): void {
  if (props.selectedIds.has(node.id) && props.selectedIds.size > 1) {
    const updates: { id: string; x: number; y: number }[] = []
    for (const id of props.selectedIds) {
      const item = nodesById.value.get(id)
      if (item) updates.push({ id, x: item.x + dx, y: item.y + dy })
    }
    emit('move-many', updates)
  } else {
    emit('select', node.id)
    emit('move', node.id, node.x + dx, node.y + dy)
  }
}
</script>

<template>
  <div
    ref="surface"
    class="graph-surface"
    tabindex="0"
    aria-label="节点画布"
    :class="{
      'hand-tool': dragCtrl.tool.value === 'hand' || dragCtrl.spaceDown.value || Boolean(panOnDrag),
      dragging: dragCtrl.drag.value?.kind === 'pan',
      marqueeing: dragCtrl.drag.value?.kind === 'marquee' && dragCtrl.drag.value.moved,
      wiring: wiring.pending.value,
      'drop-active': !!drop.dropPreview.value,
    }"
    :style="{
      '--canvas-mono': mono,
      '--header-height': layoutMetrics.headerHeight + 'px',
      '--output-height': layoutMetrics.outputHeight + 'px',
      '--row-height': layoutMetrics.rowHeight + 'px',
      '--bottom-padding': layoutMetrics.bottomPadding + 'px',
    }"
    @mousedown="$event.button === 1 && $event.preventDefault()"
    @auxclick="$event.button === 1 && $event.preventDefault()"
    @pointerdown="dragCtrl.beginDrag($event)"
    @wheel="viewport.wheel"
    @dblclick.self="!disableDblclickAdd && emit('add')"
    @dragenter="drop.onDragOver"
    @dragover="drop.onDragOver"
    @dragleave="drop.onDragLeave"
    @drop="drop.onDrop"
  >
    <canvas
      v-show="dotGridLayers.length > 0"
      ref="gridCanvas"
      class="graph-dot-grid"
      aria-hidden="true"
    />
    <div
      v-show="effectiveWorldOpacity > 0.002"
      class="world"
      :class="{ 'world-passive': !worldInteractive }"
      :style="{
        transform: `translate(${viewport.offset.value.x}px,${viewport.offset.value.y}px) scale(${viewport.zoom.value})`,
        opacity: effectiveWorldOpacity,
      }"
    >
      <FrameLayer
        v-if="frameCtrl.sortedFrames.value.length > 0"
        :frames="frameCtrl.sortedFrames.value"
        :selected-frame-id="selectedFrameId ?? ''"
        :zoom="viewport.zoom.value"
        :rect-of="frameCtrl.frameRect"
        :is-dragging="frameCtrl.isDraggingFrame"
        @begin-move="frameCtrl.beginMoveFrame"
        @begin-resize="frameCtrl.beginResizeFrame"
        @select-frame="emit('select-frame', $event)"
        @rename-frame="(id, title) => emit('rename-frame', id, title)"
      />
      <CanvasWireLayer
        :wires="wires"
        :blended-wires="blendedWires"
        :loose-wire="wiring.looseWire.value"
        :pending-output="wiring.pending.value?.output"
        :selected-wire="wiring.selectedWire.value"
        :hovered-port="wiring.hoveredPort.value"
        :focused-port="wiring.focusedPort.value"
        @select-wire="wiring.selectWire"
        @hover-wire="wiring.hoveredWire.value = $event"
        @disconnect="wiring.disconnect"
        @insert-reroute="onInsertReroute"
      />
      <template v-for="node in visibleNodes" :key="node.id">
        <slot
          v-if="metaById.get(node.id)?.previewEnabled"
          name="node-preview"
          :node="node"
          :meta="metaById.get(node.id)!"
          :position="viewport.previewPosition(node)"
          :size="layoutMetrics.previewSize"
          :moving="dragCtrl.isMovingNode(node.id) || frameCtrl.isMovingNodeWithFrame(node.id)"
          :begin-drag="(e: PointerEvent) => dragCtrl.beginDrag(e, node)"
        />
        <CanvasNodeCard
          v-if="metaById.get(node.id)"
          :node="node"
          :meta="metaById.get(node.id)!"
          :adapter="adapter"
          :metrics="layoutMetrics"
          :position="positionOfNode(node)"
          :selected="selectedIds.has(node.id)"
          :moving="dragCtrl.isMovingNode(node.id) || frameCtrl.isMovingNodeWithFrame(node.id)"
          :connected-outputs="connectedOutputs.get(node.id)"
          :connected-inputs="inputSources.get(node.id)"
          :pending-port="wiring.pending.value"
          :port-states="wiring.portStates"
          @begin-drag="dragCtrl.beginDrag($event, node)"
          @select-for-edit="selectForEdit(node)"
          @toggle-preview="togglePreview(node)"
          @hover-port="wiring.hoveredPort.value = $event"
          @focus-port="wiring.focusedPort.value = $event"
          @activate-port="wiring.activatePort"
          @start-port="wiring.startPort"
          @disconnect="wiring.disconnect(node.id, $event)"
          @nudge-node="(dx, dy) => nudgeNode(node, dx, dy)"
        >
          <template #node-icon="slotProps">
            <slot name="node-icon" v-bind="slotProps">
              <CanvasIcon name="node" :size="slotProps.size" />
            </slot>
          </template>
          <template #output-meta="slotProps">
            <slot name="output-meta" v-bind="slotProps" />
          </template>
          <template #param-field="slotProps">
            <slot
              name="param-field"
              v-bind="slotProps"
              :source="inputSources.get(node.id)?.get(slotProps.port.key)"
            />
          </template>
        </CanvasNodeCard>
      </template>
      <div
        v-if="drop.dropPreview.value"
        ref="dropGhostEl"
        class="drop-ghost"
        aria-hidden="true"
        :style="{
          transform: drop.initialGhostTransform(),
          width: drop.dropPreview.value.width + 'px',
          height: drop.dropPreview.value.height + 'px',
          '--node-accent': drop.dropPreview.value.color,
        }"
      >
        <header class="drop-ghost-header">
          <slot
            v-if="drop.dropPreview.value.kind"
            name="ghost-icon"
            :kind="drop.dropPreview.value.kind"
            :icon="drop.dropPreview.value.icon ?? drop.dropPreview.value.kind"
            :size="15"
          >
            <CanvasIcon name="node" :size="15" />
          </slot>
          <strong>{{ drop.dropPreview.value.label }}</strong>
        </header>
      </div>
    </div>

    <div v-if="dragCtrl.marqueeStyle.value" class="selection-marquee" :style="dragCtrl.marqueeStyle.value" aria-hidden="true" />

    <slot
      name="overlay"
      :bounds="viewport.bounds.value"
      :offset="viewport.offset.value"
      :zoom="viewport.zoom.value"
      :meta-by-id="metaById"
      :local="viewport.local"
      :world="viewport.world"
      :focus-point="viewport.focusPoint"
      :fit="viewport.fit"
    />

    <CanvasToolbar
      :tool="dragCtrl.tool.value"
      :zoom="viewport.zoom.value"
      :notice="wiring.notice.value"
      :pending="wiring.pending.value"
      :compatible-count="wiring.compatibleCount.value"
      :selected-wire="wiring.selectedWire.value"
      @update:tool="dragCtrl.tool.value = $event"
      @zoom-out="viewport.zoomStep(1 / 1.22)"
      @zoom-reset="viewport.setZoom(1, undefined, true)"
      @zoom-in="viewport.zoomStep(1.22)"
      @fit="fit(true)"
      @disconnect="wiring.disconnect"
    />
  </div>
</template>

<style scoped>
.graph-surface {
  height: 100%;
  width: 100%;
  min-width: 0;
  min-height: 0;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  box-sizing: border-box;
  container-type: inline-size;
  background-color: #080b11;
  user-select: none;
  touch-action: none;
  text-align: left;
  outline: none;
}
.graph-dot-grid {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}
.graph-surface:focus-visible {
  outline: 1px solid #38e8ff;
  outline-offset: -2px;
}
.world {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  transform-origin: 0 0;
}
.world.world-passive {
  pointer-events: none;
}
.world.world-passive :deep(*) {
  pointer-events: none !important;
}
.dragging,
.dragging :deep(*) {
  cursor: grabbing !important;
}
.hand-tool,
.hand-tool :deep(.graph-node) {
  cursor: grab;
}
.wiring,
.wiring :deep(.port) {
  cursor: crosshair;
}
.marqueeing,
.marqueeing :deep(*) {
  cursor: crosshair !important;
}
.selection-marquee {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 4;
  pointer-events: none;
  will-change: transform;
  box-sizing: border-box;
  border: 1px solid #38e8ff;
  border-radius: 3px;
  background: rgba(56, 232, 255, 0.1);
  box-shadow: 0 0 12px rgba(56, 232, 255, 0.16);
}
.graph-surface.drop-active {
  box-shadow: inset 0 0 0 1.5px rgba(56, 232, 255, 0.42);
}
.drop-ghost {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 3;
  pointer-events: none;
  will-change: transform;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1.5px dashed color-mix(in srgb, var(--node-accent) 75%, #38e8ff);
  background: color-mix(in srgb, var(--node-accent) 12%, rgba(15, 22, 36, 0.78));
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.52);
}
.drop-ghost-header {
  height: var(--header-height);
  padding: 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  color: color-mix(in srgb, var(--node-accent) 65%, #eff7f2);
  font-size: 13px;
}
</style>
