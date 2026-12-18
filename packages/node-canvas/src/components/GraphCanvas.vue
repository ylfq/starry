<script lang="ts">
// 同一文档内的所有画布共用 SVG 渐变标识空间，每个画布实例分配独立递增前缀
let nextWireScope = 0
</script>

<script setup lang="ts" generic="TNode extends BaseGraphNode = BaseGraphNode, TEdge extends BaseGraphEdge = BaseGraphEdge">
/**
 * 通用节点图可视化编辑画布容器（零 WGSL / WebGPU 领域依赖）。
 * 组合视口平移缩放、连线状态机、拖拽框选与外部拖放四个通用组合式函数，
 * 并通过 `CanvasAdapter` 与具名插槽（`#node-preview` / `#node-icon` / `#output-meta` / `#param-field`）
 * 接入宿主编辑器的预览表面、参数控件与领域装饰。
 */

import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { CanvasAdapter, NodeRenderMeta } from '../adapter/CanvasAdapter'
import { useCanvasDrag } from '../composables/useCanvasDrag'
import { useCanvasDrop } from '../composables/useCanvasDrop'
import { useCanvasWiring } from '../composables/useCanvasWiring'
import { useViewport } from '../composables/useViewport'
import { describeWires, indexConnections } from '../composables/WireConnections'
import type { BaseGraph, BaseGraphEdge, BaseGraphNode, ConnectOutcome, PortRef } from '../core/GraphModel'
import {
  paintAdaptiveDotGrid,
  resolveDotGridLayers,
  resolveDotGridOctave,
} from '../core/DotGrid'
import {
  DEFAULT_LAYOUT_METRICS,
  computePortAnchor,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'
import CanvasIcon from './CanvasIcon.vue'
import CanvasNodeCard from './CanvasNodeCard.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import CanvasWireLayer from './CanvasWireLayer.vue'

const props = defineProps<{
  graph: BaseGraph<TNode, TEdge>
  adapter: CanvasAdapter<TNode>
  selected: string
  selectedIds: ReadonlySet<string>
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
  'toggle-preview': [id: string]
  add: []
  'drop-node': [kind: string, x: number, y: number, meta?: unknown]
  'viewport-change': [state: { bounds: { width: number; height: number }; offset: Point; zoom: number }]
}>()

const surface = ref<HTMLElement>()
const dropGhostEl = ref<HTMLElement>()
const gridCanvas = ref<HTMLCanvasElement>()
let gridCtx: CanvasRenderingContext2D | null = null
const mono = "'IBM Plex Mono', Consolas, monospace"
const gradientPrefix = 'graph-wire-' + ++nextWireScope
const layoutMetrics = computed(() => props.metrics ?? DEFAULT_LAYOUT_METRICS)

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

let positionOfNode: (node: TNode) => Point = node => node
const viewport = useViewport(
  surface,
  () => props.graph.nodes,
  metaById,
  node => positionOfNode(node),
  props.metrics ?? DEFAULT_LAYOUT_METRICS,
  {
    ...(props.minZoom !== undefined ? { minZoom: props.minZoom } : {}),
    fitMinZoom: 0.24,
  },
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
  adapter: props.adapter,
  anchor,
  connect: props.connect,
  compatiblePorts: props.compatiblePorts,
  onDisconnect: (to, input) => emit('disconnect', to, input),
})

const drop = useCanvasDrop({
  surface,
  ghostEl: dropGhostEl,
  offset: viewport.offset,
  zoom: viewport.zoom,
  local: viewport.local,
  world: viewport.world,
  adapter: () => props.adapter.dragDrop,
  metrics: props.metrics ?? DEFAULT_LAYOUT_METRICS,
  onDropNode: (kind, x, y, meta) => emit('drop-node', kind, x, y, meta),
})

const dragCtrl = useCanvasDrag({
  surface,
  viewport,
  nodes: () => props.graph.nodes,
  nodesById,
  metaById,
  selectedIds: () => props.selectedIds,
  metrics: props.metrics ?? DEFAULT_LAYOUT_METRICS,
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
positionOfNode = dragCtrl.position

watch(
  [viewport.bounds, viewport.offset, viewport.zoom],
  ([bounds, offset, zoom]) => {
    emit('viewport-change', { bounds, offset, zoom })
  },
  { flush: 'post' },
)

defineExpose({
  fit: viewport.fit,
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

// 单一缩放阈值直接切换点阵八度：稳态不保留半虚半实点，跨过阈值一次性短时平滑过渡至目标密度
const DOT_GRID_TRANSITION_MS = 150
const gridFromOctave = ref(resolveDotGridOctave(viewport.zoom.value))
const gridToOctave = ref(gridFromOctave.value)
const gridTransitionProgress = ref(1)
let gridInitialized = false
let gridSwitchRaf = 0

function cancelGridSwitchRaf(): void {
  if (gridSwitchRaf) {
    cancelAnimationFrame(gridSwitchRaf)
    gridSwitchRaf = 0
  }
}

function startGridOctaveTransition(nextOctave: number): void {
  cancelGridSwitchRaf()
  const reduced =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  if (reduced || effectiveWorldOpacity.value <= 0.01) {
    gridFromOctave.value = nextOctave
    gridToOctave.value = nextOctave
    gridTransitionProgress.value = 1
    return
  }

  let initialProgress = 0
  if (gridTransitionProgress.value < 1 && nextOctave === gridFromOctave.value) {
    // 过渡中途反向跨回原八度：对称翻转进度以保持当前细层瞬时透明度连续无跳变
    initialProgress = 1 - gridTransitionProgress.value
    gridFromOctave.value = gridToOctave.value
    gridToOctave.value = nextOctave
  } else {
    gridFromOctave.value = gridToOctave.value
    gridToOctave.value = nextOctave
  }

  gridTransitionProgress.value = initialProgress
  const remainingSpan = 1 - initialProgress
  const duration = Math.max(40, DOT_GRID_TRANSITION_MS * remainingSpan)
  const startTime = performance.now()

  const step = (now: number) => {
    const rawT = Math.min(1, (now - startTime) / duration)
    const eased = 1 - Math.pow(1 - rawT, 3)
    if (rawT >= 1) {
      gridFromOctave.value = gridToOctave.value
      gridTransitionProgress.value = 1
      gridSwitchRaf = 0
      return
    }
    gridTransitionProgress.value = initialProgress + remainingSpan * eased
    gridSwitchRaf = requestAnimationFrame(step)
  }
  gridSwitchRaf = requestAnimationFrame(step)
}

watch(
  [viewport.zoom, () => viewport.bounds.value.width > 0],
  ([z, hasBounds]) => {
    if (!gridInitialized) {
      const initial = resolveDotGridOctave(z)
      gridFromOctave.value = initial
      gridToOctave.value = initial
      gridTransitionProgress.value = 1
      if (hasBounds) gridInitialized = true
      return
    }
    const nextOctave = resolveDotGridOctave(z, gridToOctave.value)
    if (nextOctave !== gridToOctave.value) {
      startGridOctaveTransition(nextOctave)
    }
  },
  { immediate: true },
)

onBeforeUnmount(cancelGridSwitchRaf)

const dotGridLayers = computed(() =>
  resolveDotGridLayers({
    zoom: viewport.zoom.value,
    fromOctave: gridFromOctave.value,
    toOctave: gridToOctave.value,
    progress: gridTransitionProgress.value,
    opacity: effectiveWorldOpacity.value,
  }),
)

const DOT_GRID_BG_COLOR = '#080b11'

function drawDotGrid(): void {
  const canvas = gridCanvas.value
  if (!canvas) return
  const { width, height } = viewport.bounds.value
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
    // 使用不透明 2D 上下文免除合成器整屏透明混合开销
    gridCtx = canvas.getContext('2d', { alpha: false })
    if (!gridCtx) return
  }

  paintAdaptiveDotGrid(
    gridCtx,
    width,
    height,
    bw / width,
    bh / height,
    viewport.offset.value,
    dotGridLayers.value,
    DOT_GRID_BG_COLOR,
  )
}

watch(
  [gridCanvas, viewport.bounds, viewport.offset, viewport.zoom, dotGridLayers],
  drawDotGrid,
  { flush: 'post', immediate: true },
)

const wires = computed(() =>
  describeWires(props.graph.edges, metaById.value, props.adapter, anchor, gradientPrefix),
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
      'grid-hidden': dotGridLayers.length === 0,
    }"
    :style="{
      '--canvas-mono': mono,
      '--header-height': layoutMetrics.headerHeight + 'px',
      '--output-height': layoutMetrics.outputHeight + 'px',
      '--row-height': layoutMetrics.rowHeight + 'px',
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
      />
      <template v-for="node in graph.nodes" :key="node.id">
        <slot
          v-if="metaById.get(node.id)?.previewEnabled"
          name="node-preview"
          :node="node"
          :meta="metaById.get(node.id)!"
          :position="viewport.previewPosition(node)"
          :size="layoutMetrics.previewSize"
          :moving="dragCtrl.isMovingNode(node.id)"
          :begin-drag="(e: PointerEvent) => dragCtrl.beginDrag(e, node)"
        />
        <CanvasNodeCard
          v-if="metaById.get(node.id)"
          :node="node"
          :meta="metaById.get(node.id)!"
          :adapter="adapter"
          :metrics="layoutMetrics"
          :position="dragCtrl.position(node)"
          :selected="selectedIds.has(node.id)"
          :moving="dragCtrl.isMovingNode(node.id)"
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
      @fit="viewport.fit(true)"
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
