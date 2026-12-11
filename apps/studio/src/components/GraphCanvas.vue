<script setup lang="ts">
/**
 * 繁星（Starry）画布装配组件。
 * 基于通用的 `@starry/node-canvas` `<GraphCanvas>`，载入 `wgslCanvasAdapter` 领域规则，
 * 并通过具名插槽挂接 WebGPU 缩略图预览、WGSL 节点图标、公式/标量实时读数与内联参数控件。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  GraphCanvas as CoreGraphCanvas,
  previewBoxPosition,
  type Point,
  type PortRef,
} from '@starry/node-canvas'
import { computed, ref } from 'vue'
import { findNodeParam, wgslCanvasAdapter, wgslNodeWidth } from '../adapters/wgslCanvasAdapter'
import { resolveDrivenParam, type DrivenParamState } from '../editor/DrivenValues'
import { useGPUThumbnails } from '../editor/canvas/useGPUThumbnails'
import type { ConnectOutcome } from '../editor/useGraphEditor'
import {
  definitionOf,
  nodeLabel,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
  type ParamValue,
} from '../graph'
import Icon from './Icon.vue'
import NodeParamField from './NodeParamField.vue'

const props = defineProps<{
  graph: Graph
  selected: string
  selectedIds: ReadonlySet<string>
  connect: (from: string, to: string, input: string, output?: string) => ConnectOutcome
  compatiblePorts: (pending: PortRef) => Set<string>
}>()

const emit = defineEmits<{
  select: [id: string]
  'select-many': [ids: readonly string[], primary?: string]
  move: [id: string, x: number, y: number]
  'move-many': [updates: readonly { id: string; x: number; y: number }[]]
  disconnect: [to: string, input: string]
  'toggle-preview': [id: string]
  'edit-param': [id: string, key: string, value: ParamValue]
  'finish-edit': []
  add: []
  'drop-node': [kind: Kind, x: number, y: number, signature?: string]
}>()

const coreCanvas = ref<{
  fit: () => void
  centerPoint: () => Point
  previewPosition: (node: GNode) => Point
}>()

const viewportBounds = ref({ width: 0, height: 0 })
const viewportOffset = ref<Point>({ x: 0, y: 0 })
const viewportZoom = ref(1)

const nodesById = computed(() => new Map(props.graph.nodes.map(node => [node.id, node])))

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

defineExpose({
  fit: () => coreCanvas.value?.fit(),
  centerPoint: () => coreCanvas.value?.centerPoint() ?? { x: 220, y: 160 },
})
</script>

<template>
  <CoreGraphCanvas
    ref="coreCanvas"
    :graph="graph as { nodes: readonly GNode[]; edges: readonly Edge[] }"
    :adapter="wgslCanvasAdapter"
    :selected="selected"
    :selected-ids="selectedIds"
    :connect="connect"
    :compatible-ports="compatiblePorts"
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
      <canvas
        :ref="el => bindCanvas(node.id, el)"
        class="node-preview"
        role="img"
        :aria-label="nodeLabel(node) + '预览'"
        :data-preview-node="node.id"
        :class="{ 'moving-preview': moving, 'compiling-preview': compilingNodes.has(node.id) }"
        :style="{
          left: position.x + 'px',
          top: position.y + 'px',
          width: size + 'px',
          height: size + 'px',
        }"
        @pointerdown.stop="beginDrag($event)"
      />
    </template>

    <template #node-icon="{ icon, size }">
      <Icon :name="icon" :size="size" />
    </template>

    <template #ghost-icon="{ icon, size }">
      <Icon :name="icon" :size="size" />
    </template>

    <template #output-meta="{ node, port }">
      <span v-if="!port.key && definitionOf(node.kind).formula" class="formula">{{
        definitionOf(node.kind).formula
      }}</span>
      <span v-if="!port.key && readoutNodes.has(node.id)" class="scalar-value" :aria-label="nodeLabel(node) + '当前值'">
        {{ readouts[node.id] ?? '…' }}
      </span>
    </template>

    <template #param-field="{ node, port, source }">
      <NodeParamField
        v-if="findNodeParam(node, port.key)"
        :key="node.kind + ':' + (node.signature ?? '')"
        :node="node"
        :param="findNodeParam(node, port.key)!"
        :label="port.label"
        :driven-state="drivenStateOf(node, port.key, source)"
        @change="emit('edit-param', node.id, port.key, $event)"
        @finish="emit('finish-edit')"
      />
    </template>
  </CoreGraphCanvas>
</template>

<style scoped>
.formula,
.scalar-value {
  font: 10px/1.4 var(--canvas-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.formula {
  color: #aebbb6;
}
.scalar-value {
  color: #c5e6d6;
  font-weight: 600;
  flex-shrink: 0;
}
.node-preview {
  display: block;
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  border: 1px solid #5b6462;
  border-radius: 6px;
  background: #192020;
  box-shadow: 0 3px 10px #0005;
  cursor: grab;
}
.node-preview.moving-preview {
  cursor: grabbing;
}
.node-preview.compiling-preview {
  background: linear-gradient(110deg, #192020 25%, #24302d 45%, #192020 65%);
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
