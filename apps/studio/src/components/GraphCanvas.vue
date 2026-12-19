<script setup lang="ts">
/**
 * 繁星（Starry）画布装配组件。
 * 基于通用的 `@starry/node-canvas` `<GraphCanvas>`，载入 `wgslCanvasAdapter` 领域规则，
 * 并通过具名插槽挂接 WebGPU 缩略图预览、WGSL 节点图标、公式/标量实时读数、内联参数控件
 * 以及低缩放无缝过渡的「星河」彩蛋视界。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  GraphCanvas as CoreGraphCanvas,
  previewBoxPosition,
  type Point,
  type PortRef,
} from '@starry/node-canvas'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { createWgslCanvasAdapter, findNodeParam, wgslNodeWidth } from '../adapters/wgslCanvasAdapter'
import { resolveDrivenParam, type DrivenParamState } from '../editor/DrivenValues'
import {
  GALAXY_EXIT_ZOOM,
  GALAXY_MIN_ZOOM,
  GALAXY_SWITCH_ZOOM,
} from '../editor/canvas/galaxyField'
import { useGPUThumbnails } from '../editor/canvas/useGPUThumbnails'
import type { ConnectOutcome } from '../editor/useGraphEditor'
import {
  aggregateIdFromKind,
  findBuiltinAttributeDef,
  findBuiltinUniformDef,
  indexResolvedGraph,
  isAggregateKind,
  nodeLabel,
  resolveThumbShapeFromIndex,
  type AggregatePortDef,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type ParamValue,
  type ThumbShape,
} from '../graph'
import Icon from './Icon.vue'
import NodeParamField from './NodeParamField.vue'
import StarryGalaxyOverlay from './StarryGalaxyOverlay.vue'

const props = defineProps<{
  graph: Graph
  selected: string
  selectedIds: ReadonlySet<string>
  connect: (from: string, to: string, input: string, output?: string) => ConnectOutcome
  compatiblePorts: (pending: PortRef) => Set<string>
  materialUniforms?: readonly MaterialUniformDef[] | undefined
  materialAttributes?: readonly MaterialAttributeDef[] | undefined
  aggregateInputs?: readonly AggregatePortDef[] | undefined
  registryTick?: number | undefined
}>()

const emit = defineEmits<{
  select: [id: string]
  'select-many': [ids: readonly string[], primary?: string]
  move: [id: string, x: number, y: number]
  'move-many': [updates: readonly { id: string; x: number; y: number }[]]
  disconnect: [to: string, input: string]
  'toggle-preview': [id: string]
  'toggle-preview-shape': [id: string]
  'edit-param': [id: string, key: string, value: ParamValue]
  'finish-edit': []
  'galaxy-change': [active: boolean]
  'enter-aggregate': [aggId: string]
  add: []
  'drop-node': [kind: Kind, x: number, y: number, signature?: string]
}>()

const hostEl = ref<HTMLElement>()
const coreCanvas = ref<{
  fit: (animate?: boolean) => void
  centerPoint: () => Point
  focusPoint: (worldPt: Point, targetZoom?: number, durationMs?: number) => void
  previewPosition: (node: GNode) => Point
}>()
const galaxyRef = ref<InstanceType<typeof StarryGalaxyOverlay>>()

const viewportBounds = ref({ width: 0, height: 0 })
const viewportOffset = ref<Point>({ x: 0, y: 0 })
const viewportZoom = ref(1)

// 单一缩放阈值直接切换：不再按缩放区间分阶半透明，跨过阈值即一次性平滑过渡至目标视图
const GALAXY_TRANSITION_MS = 180
const isGalaxyMode = ref(false)
const galaxyProgress = ref(0)
let galaxySwitchRaf = 0

function cancelGalaxySwitchRaf(): void {
  if (galaxySwitchRaf) {
    cancelAnimationFrame(galaxySwitchRaf)
    galaxySwitchRaf = 0
  }
}

function animateGalaxySwitch(toGalaxy: boolean): void {
  cancelGalaxySwitchRaf()
  const target = toGalaxy ? 1 : 0
  const reduced =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  if (reduced || Math.abs(galaxyProgress.value - target) < 0.005) {
    galaxyProgress.value = target
    return
  }
  const from = galaxyProgress.value
  const duration = Math.max(40, GALAXY_TRANSITION_MS * Math.abs(target - from))
  const startTime = performance.now()
  const step = (now: number) => {
    const rawT = Math.min(1, (now - startTime) / duration)
    const eased = 1 - Math.pow(1 - rawT, 3)
    galaxyProgress.value = rawT >= 1 ? target : from + (target - from) * eased
    if (rawT < 1) {
      galaxySwitchRaf = requestAnimationFrame(step)
    } else {
      galaxySwitchRaf = 0
    }
  }
  galaxySwitchRaf = requestAnimationFrame(step)
}

watch(viewportZoom, z => {
  if (!isGalaxyMode.value && z < GALAXY_SWITCH_ZOOM) {
    isGalaxyMode.value = true
    animateGalaxySwitch(true)
  } else if (isGalaxyMode.value && z >= GALAXY_EXIT_ZOOM) {
    isGalaxyMode.value = false
    animateGalaxySwitch(false)
  }
})

onBeforeUnmount(cancelGalaxySwitchRaf)

const worldOpacity = computed(() => 1 - galaxyProgress.value)
const isGalaxyInteractive = computed(() => isGalaxyMode.value)
watch(isGalaxyInteractive, active => emit('galaxy-change', active), { immediate: true })
// 完全进入星河视界后暂停 WebGPU 缩略图绘制（切回编辑态瞬间恢复，零重编译）
const thumbnailsSuspended = computed(() => worldOpacity.value <= 0.02)

const nodesById = computed(() => new Map(props.graph.nodes.map(node => [node.id, node])))
const graphIndex = computed(() => indexResolvedGraph(props.graph))
/** 预计算各节点缩略图几何映射形态，避免模板中每张节点卡单次渲染重复回溯祖先子图。 */
const thumbShapeById = computed(() => {
  const map = new Map<string, ThumbShape>()
  const idx = graphIndex.value
  for (const node of props.graph.nodes) {
    map.set(node.id, resolveThumbShapeFromIndex(idx, node.id))
  }
  return map
})
function thumbShapeOf(nodeId: string): ThumbShape {
  return thumbShapeById.value.get(nodeId) ?? 'plane'
}
const connectedInputsByNode = computed(() => {
  const map = new Map<string, Set<string>>()
  for (const edge of props.graph.edges) {
    let set = map.get(edge.to)
    if (!set) {
      set = new Set<string>()
      map.set(edge.to, set)
    }
    set.add(edge.input)
  }
  return map
})
const uniformNamesById = computed(
  () => new Map((props.materialUniforms ?? []).map(u => [u.id, u.name])),
)
const attributeNamesById = computed(
  () => new Map((props.materialAttributes ?? []).map(a => [a.id, a.name])),
)
const canvasAdapter = computed(() => {
  void props.registryTick
  return createWgslCanvasAdapter(
    nodeId => connectedInputsByNode.value.get(nodeId),
    (kind, refId) =>
      kind === 'uniform'
        ? (findBuiltinUniformDef(refId)?.name ?? uniformNamesById.value.get(refId))
        : (findBuiltinAttributeDef(refId)?.name ?? attributeNamesById.value.get(refId)),
  )
})

function previewPosition(node: GNode): Point {
  return (
    coreCanvas.value?.previewPosition(node) ??
    previewBoxPosition(
      wgslNodeWidth(node.kind),
      node,
      DEFAULT_LAYOUT_METRICS.previewSize,
      DEFAULT_LAYOUT_METRICS.previewGap,
    )
  )
}

const { readouts, portReadouts, readoutNodes, spatialNodes, compilingNodes, bindCanvas } = useGPUThumbnails(
  props,
  nodesById,
  {
    bounds: viewportBounds,
    offset: viewportOffset,
    zoom: viewportZoom,
    previewPosition,
    suspended: thumbnailsSuspended,
  },
)

function onViewportChange(state: { bounds: { width: number; height: number }; offset: Point; zoom: number }): void {
  viewportBounds.value = state.bounds
  viewportOffset.value = state.offset
  viewportZoom.value = state.zoom
}

function drivenStateOf(
  node: GNode,
  portKey: string,
  source: { readonly node: GNode; readonly output: string | undefined } | undefined,
): DrivenParamState | undefined {
  if (!source) return undefined
  const param = findNodeParam(node, portKey)
  if (!param) return undefined
  return resolveDrivenParam(param, source.node, source.output, portReadouts.value, spatialNodes.value)
}

function onDropNode(kind: string, x: number, y: number, meta?: unknown): void {
  emit('drop-node', kind, x, y, typeof meta === 'string' ? meta : undefined)
}

// ── 星河态轻量化鼠标命中与聚焦委托（仅在星河激活期执行，不干扰正常编辑事件流） ──
let downClient: Point | null = null

function localPointOf(event: MouseEvent): Point {
  const rect = hostEl.value?.getBoundingClientRect()
  return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
}

function onHostPointerDown(event: PointerEvent): void {
  if (!isGalaxyInteractive.value) return
  if (event.button === 0) downClient = { x: event.clientX, y: event.clientY }
}

function onHostPointerMove(event: PointerEvent): void {
  if (!isGalaxyInteractive.value) return
  galaxyRef.value?.handleSurfacePointerMove(localPointOf(event))
}

function onHostPointerLeave(): void {
  if (!isGalaxyInteractive.value) return
  galaxyRef.value?.handleSurfacePointerLeave()
}

function onHostClick(event: MouseEvent): void {
  if (!isGalaxyInteractive.value) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('.canvas-tools, .galaxy-banner, button')) return
  if (downClient && Math.hypot(event.clientX - downClient.x, event.clientY - downClient.y) > 5) {
    downClient = null
    return
  }
  downClient = null
  galaxyRef.value?.handleSurfaceClick(localPointOf(event))
}

function onHostDblClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null
  if (isGalaxyInteractive.value) {
    if (target?.closest('.canvas-tools, .galaxy-banner, button')) return
    galaxyRef.value?.handleSurfaceDblClick(localPointOf(event))
    return
  }
  // 双击画布上的自定义聚合节点卡片标题/空白区即可钻取进入其内部纯运算子图
  if (target?.closest('input, select, textarea, button, [data-port-node]')) return
  const cardEl = target?.closest('[data-node-id]')
  const nodeId = cardEl?.getAttribute('data-node-id')
  if (!nodeId) return
  const node = nodesById.value.get(nodeId)
  if (node && isAggregateKind(node.kind)) {
    event.stopPropagation()
    emit('enter-aggregate', aggregateIdFromKind(node.kind))
  }
}

function focusStar(worldPt: Point): void {
  coreCanvas.value?.focusPoint(worldPt, 0.92, 240)
}

function exitGalaxy(): void {
  coreCanvas.value?.fit(true)
}

function toggleGalaxy(): void {
  if (isGalaxyInteractive.value) {
    exitGalaxy()
    return
  }
  const nodes = props.graph.nodes
  let cx = 220
  let cy = 160
  if (nodes.length > 0) {
    let sx = 0
    let sy = 0
    for (const n of nodes) {
      sx += n.x + wgslNodeWidth(n.kind) * 0.5
      sy += n.y + 70
    }
    cx = sx / nodes.length
    cy = sy / nodes.length
  }
  coreCanvas.value?.focusPoint({ x: cx, y: cy }, 0.095, 250)
}

defineExpose({
  fit: (animate = false) => coreCanvas.value?.fit(animate),
  centerPoint: () => coreCanvas.value?.centerPoint() ?? { x: 220, y: 160 },
  toggleGalaxy,
})
</script>

<template>
  <div
    ref="hostEl"
    class="studio-canvas-host"
    @pointerdown.capture="onHostPointerDown"
    @pointermove="onHostPointerMove"
    @pointerleave="onHostPointerLeave"
    @click="onHostClick"
    @dblclick="onHostDblClick"
  >
    <CoreGraphCanvas
      ref="coreCanvas"
      :graph="graph as { nodes: readonly GNode[]; edges: readonly Edge[] }"
      :adapter="canvasAdapter"
      :selected="selected"
      :selected-ids="selectedIds"
      :connect="connect"
      :compatible-ports="compatiblePorts"
      :min-zoom="GALAXY_MIN_ZOOM"
      :world-opacity="worldOpacity"
      :pan-on-drag="isGalaxyInteractive"
      :disable-dblclick-add="isGalaxyInteractive"
      @select="emit('select', $event)"
      @select-many="(ids, primary) => emit('select-many', ids, primary)"
      @move="(id, x, y) => emit('move', id, x, y)"
      @move-many="emit('move-many', $event)"
      @disconnect="(to, input) => emit('disconnect', to, input)"
      @toggle-preview="emit('toggle-preview', $event)"
      @add="emit('add')"
      @drop-node="onDropNode"
      @viewport-change="onViewportChange"
    >
      <template #node-preview="{ node, position, size, moving, beginDrag }">
        <div
          class="node-preview-box"
          :class="{ 'moving-preview': moving }"
          :style="{
            transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
            width: size + 'px',
            height: size + 'px',
          }"
          @pointerdown.stop="beginDrag($event)"
        >
          <canvas
            :ref="el => bindCanvas(node.id, el)"
            class="node-preview"
            role="img"
            :aria-label="nodeLabel(node) + '预览'"
            :data-preview-node="node.id"
            :class="{ 'compiling-preview': compilingNodes.has(node.id) }"
          />
          <button
            v-tip="
              thumbShapeOf(node.id) === 'sphere'
                ? '球面缩略图 · 点击切换为平面'
                : '平面缩略图 · 点击切换为球面'
            "
            type="button"
            class="thumb-shape-toggle"
            :class="{ 'is-sphere': thumbShapeOf(node.id) === 'sphere' }"
            :aria-label="
              nodeLabel(node) + (thumbShapeOf(node.id) === 'sphere' ? '切换为平面缩略图' : '切换为球面缩略图')
            "
            @pointerdown.stop
            @click.stop="emit('toggle-preview-shape', node.id)"
          >
            <Icon :name="thumbShapeOf(node.id) === 'sphere' ? 'sphere' : 'plane'" :size="12" />
          </button>
        </div>
      </template>

      <template #node-icon="{ icon, size }">
        <Icon :name="icon" :size="size" />
      </template>

      <template #ghost-icon="{ icon, size }">
        <Icon :name="icon" :size="size" />
      </template>

      <template #output-meta="{ node, port }">
        <span v-if="!port.key && readoutNodes.has(node.id)" class="scalar-value" :aria-label="nodeLabel(node) + '当前值'">
          {{ readouts[node.id] ?? '…' }}
        </span>
      </template>

      <template #param-field="{ node, port, source }">
        <NodeParamField
          v-if="findNodeParam(node, port.key)"
          :key="node.kind + ':' + (node.signature ?? '') + ':' + (registryTick ?? 0)"
          :node="node"
          :param="findNodeParam(node, port.key)!"
          :label="port.label"
          :driven-state="drivenStateOf(node, port.key, source)"
          :material-uniforms="materialUniforms"
          :material-attributes="materialAttributes"
          :aggregate-inputs="aggregateInputs"
          @change="emit('edit-param', node.id, port.key, $event)"
          @finish="emit('finish-edit')"
        />
      </template>

      <template #overlay="{ bounds, offset, zoom, metaById }">
        <StarryGalaxyOverlay
          ref="galaxyRef"
          :graph="graph"
          :meta-by-id="metaById"
          :bounds="bounds"
          :offset="offset"
          :zoom="zoom"
          :active="isGalaxyMode"
          :progress="galaxyProgress"
          :selected="selected"
          :selected-ids="selectedIds"
          @select="emit('select', $event)"
          @clear-selection="emit('select-many', [])"
          @focus-star="focusStar"
          @exit-galaxy="exitGalaxy"
        />
      </template>
    </CoreGraphCanvas>
  </div>
</template>

<style scoped>
.studio-canvas-host {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.scalar-value {
  font: 10px/1.4 var(--canvas-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #7df2ff;
  font-weight: 600;
  flex-shrink: 0;
}
.node-preview-box {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 1;
  box-sizing: border-box;
  border: 1px solid rgba(148, 174, 214, 0.26);
  border-radius: 7px;
  overflow: hidden;
  background: #0c121e;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  cursor: grab;
}
.node-preview-box.moving-preview {
  cursor: grabbing;
}
.node-preview {
  display: block;
  width: 100%;
  height: 100%;
}
.thumb-shape-toggle {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 20px;
  height: 20px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid rgba(148, 174, 214, 0.28);
  border-radius: 4px;
  background: rgba(9, 14, 23, 0.84);
  color: #a4b7d0;
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.14s ease,
    background 0.14s ease,
    color 0.14s ease,
    border-color 0.14s ease;
}
.node-preview-box:hover .thumb-shape-toggle,
.node-preview-box:focus-within .thumb-shape-toggle {
  opacity: 1;
}
.thumb-shape-toggle.is-sphere {
  color: #38e8ff;
  border-color: rgba(56, 232, 255, 0.42);
}
.thumb-shape-toggle:hover,
.thumb-shape-toggle:focus-visible {
  background: rgba(18, 34, 52, 0.94);
  color: #ebfcff;
  border-color: #38e8ff;
  outline: none;
}
@media (pointer: coarse) {
  .thumb-shape-toggle {
    opacity: 0.9;
  }
}
.node-preview.compiling-preview {
  background: linear-gradient(110deg, #0c121e 25%, #16273d 45%, #0c121e 65%);
  background-size: 200% 100%;
  animation: preview-shimmer 1.3s linear infinite;
}
@keyframes preview-shimmer {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: -100% 0;
  }
}
</style>
