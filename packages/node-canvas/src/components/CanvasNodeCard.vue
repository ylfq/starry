<script setup lang="ts" generic="TNode extends BaseGraphNode = BaseGraphNode">
/**
 * 通用画布节点卡片组件。
 * 渲染标题栏、预览开关、输出/输入端口圆点、端口悬浮提示与键盘导航，
 * 节点图标、输出附加信息与行内参数控件全部通过具名插槽交由宿主自定义。
 */

import { computed } from 'vue'
import type {
  CanvasAdapter,
  NodeRenderMeta,
  PortTipContent,
  RenderInputPort,
  RenderOutputPort,
} from '../adapter/CanvasAdapter'
import type { PortVisualStates } from '../composables/useCanvasWiring'
import { samePort } from '../composables/WireConnections'
import type { BaseGraphNode, PortRef } from '../core/GraphModel'
import {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'
import { vPortTip } from '../directives/vPortTip'
import CanvasIcon from './CanvasIcon.vue'

const props = defineProps<{
  node: TNode
  meta: NodeRenderMeta
  adapter: CanvasAdapter<TNode>
  position: Point
  selected: boolean
  moving: boolean
  connectedOutputs: ReadonlySet<string | undefined> | undefined
  connectedInputs: ReadonlyMap<string, unknown> | undefined
  pendingPort: PortRef | undefined
  portStates: (port: PortRef) => PortVisualStates
  metrics?: CanvasLayoutMetrics
}>()

const emit = defineEmits<{
  'begin-drag': [event: PointerEvent]
  'select-for-edit': []
  'toggle-preview': []
  'hover-port': [port: PortRef | undefined]
  'focus-port': [port: PortRef | undefined]
  'activate-port': [port: PortRef]
  'start-port': [event: PointerEvent, port: PortRef]
  disconnect: [inputKey: string]
  'nudge-node': [dx: number, dy: number]
}>()

const cardHeight = computed(() =>
  cardHeightFromCounts(props.meta.outputs.length, props.meta.inputs.length, props.metrics ?? DEFAULT_LAYOUT_METRICS),
)

function portStyle(typeId: string) {
  return props.adapter.resolvePortStyle(typeId)
}

function outputPortLabel(port: RenderOutputPort): string {
  return port.key ? port.label : portStyle(port.typeId).badge
}

function outputPortTip(port: RenderOutputPort): PortTipContent {
  const style = portStyle(port.typeId)
  const hint = props.adapter.resolvePortHint?.(props.node, 'out', port.key) ?? undefined
  return {
    direction: '输出',
    label: outputPortLabel(port),
    typeId: port.typeId,
    typeName: style.name,
    codeLabel: style.codeLabel ?? style.badge,
    color: style.color,
    hint,
  }
}

function inputPortTip(port: RenderInputPort): PortTipContent {
  const style = portStyle(port.typeId)
  const hint = props.adapter.resolvePortHint?.(props.node, 'in', port.key) ?? undefined
  return {
    direction: '输入',
    label: port.label,
    typeId: port.typeId,
    typeName: style.name,
    codeLabel: style.codeLabel ?? style.badge,
    color: style.color,
    hint,
  }
}

function onNodeKeydown(event: KeyboardEvent): void {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter') {
    emit('select-for-edit')
    return
  }
  const delta: Record<string, Point> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
  }
  const d = delta[event.key]
  if (d) {
    event.preventDefault()
    const amount = event.shiftKey ? 32 : 8
    emit('nudge-node', amount * d.x, amount * d.y)
  }
}
</script>

<template>
  <section
    class="graph-node"
    tabindex="0"
    :data-node-id="node.id"
    :class="{ selected, moving }"
    :aria-label="meta.title"
    :style="{
      left: position.x + 'px',
      top: position.y + 'px',
      width: meta.width + 'px',
      height: cardHeight + 'px',
      '--node-accent': meta.accentColor,
    }"
    @pointerdown.stop="emit('begin-drag', $event)"
    @focus.self="emit('select-for-edit')"
    @keydown="onNodeKeydown"
  >
    <header class="node-header">
      <span class="node-icon">
        <slot name="node-icon" :node="node" :icon="meta.icon ?? node.kind" :size="16">
          <CanvasIcon name="node" :size="16" />
        </slot>
      </span>
      <div class="node-name" :title="meta.subtitle ? meta.title + ' · ' + meta.subtitle : meta.title">
        <strong>{{ meta.title }}</strong>
        <span v-if="meta.subtitle">{{ meta.subtitle }}</span>
      </div>
      <button
        v-if="meta.showPreviewToggle !== false"
        class="preview-toggle"
        type="button"
        :aria-pressed="Boolean(meta.previewEnabled)"
        :aria-label="(meta.previewEnabled ? '隐藏' : '显示') + meta.title + '预览'"
        :title="meta.previewEnabled ? '隐藏节点预览' : '显示节点预览'"
        @pointerdown="$event.button === 0 && $event.stopPropagation()"
        @click.stop="emit('toggle-preview')"
      >
        <CanvasIcon :name="meta.previewEnabled ? 'eye' : 'eye-off'" :size="15" />
      </button>
    </header>

    <div v-for="port in meta.outputs" :key="port.key ?? 'output'" class="output-row">
      <slot name="output-meta" :node="node" :port="port" />
      <button
        type="button"
        class="port output-port"
        :data-port-node="node.id"
        :data-output="port.key"
        :data-port-type="port.typeId"
        :class="portStates({ id: node.id, output: port.key })"
        :aria-pressed="samePort(pendingPort, { id: node.id, output: port.key })"
        v-port-tip="outputPortTip(port)"
        :style="{ '--port-color': portStyle(port.typeId).color }"
        :aria-label="meta.title + '输出' + outputPortLabel(port)"
        @pointerenter="emit('hover-port', { id: node.id, output: port.key })"
        @pointerleave="emit('hover-port', undefined)"
        @focus="emit('focus-port', { id: node.id, output: port.key })"
        @blur="emit('focus-port', undefined)"
        @click="!$event.detail && emit('activate-port', { id: node.id, output: port.key })"
        @pointerdown="emit('start-port', $event, { id: node.id, output: port.key })"
        @keydown.enter.prevent="emit('activate-port', { id: node.id, output: port.key })"
        @keydown.space.prevent="emit('activate-port', { id: node.id, output: port.key })"
      >
        <span v-if="port.key" class="component-key">{{ port.label }}</span>
        <template v-else>{{ outputPortLabel(port) }}</template>
        <i :class="{ connected: connectedOutputs?.has(port.key) }" />
      </button>
    </div>

    <div class="ports">
      <div
        v-for="port in meta.inputs"
        :key="port.key"
        class="port-row"
        :class="{ 'has-param': !!port.hasParam, portless: !!port.portless }"
        :data-port-node="node.id"
        :data-input="port.portless ? undefined : port.key"
      >
        <button
          v-if="!port.portless"
          type="button"
          class="port input-port"
          :data-port-node="node.id"
          :data-input="port.key"
          :data-port-type="port.typeId"
          :class="[portStates({ id: node.id, input: port.key }), { 'socket-only': !!port.hasParam }]"
          :aria-pressed="samePort(pendingPort, { id: node.id, input: port.key })"
          v-port-tip="inputPortTip(port)"
          :style="{ '--port-color': portStyle(port.typeId).color }"
          :aria-label="meta.title + '输入' + port.label"
          @pointerenter="emit('hover-port', { id: node.id, input: port.key })"
          @pointerleave="emit('hover-port', undefined)"
          @focus="emit('focus-port', { id: node.id, input: port.key })"
          @blur="emit('focus-port', undefined)"
          @pointerdown="emit('start-port', $event, { id: node.id, input: port.key })"
          @click="!$event.detail && emit('activate-port', { id: node.id, input: port.key })"
          @keydown.enter.prevent="emit('activate-port', { id: node.id, input: port.key })"
          @keydown.space.prevent="emit('activate-port', { id: node.id, input: port.key })"
          @contextmenu.prevent.stop="emit('disconnect', port.key)"
        >
          <i :class="{ connected: connectedInputs?.has(port.key) }" />
          <template v-if="!port.hasParam">{{ port.label }}</template>
        </button>
        <span
          v-if="port.hasParam"
          class="param-slot"
          @pointerdown.capture="$event.button === 0 && emit('select-for-edit')"
          @focusin="emit('select-for-edit')"
          @contextmenu.prevent.stop="!port.portless && emit('disconnect', port.key)"
        >
          <slot
            name="param-field"
            :node="node"
            :port="port"
            :connected="Boolean(!port.portless && connectedInputs?.has(port.key))"
          />
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.graph-node {
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  border-radius: 9px;
  background: #232627;
  color: #eaeded;
  box-shadow:
    inset 0 0 0 1px #43494a,
    0 5px 12px #0003;
  cursor: grab;
  outline: none;
}
.graph-node.selected,
.graph-node:focus-visible {
  z-index: 2;
  box-shadow:
    inset 0 0 0 1.5px #8ed9bf,
    0 0 0 3px #80dbac0d,
    0 5px 14px #0003;
}
.graph-node.moving {
  cursor: grabbing !important;
}
.node-header {
  height: var(--header-height);
  padding: 0 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
}
.node-icon {
  color: var(--node-accent);
  background: color-mix(in srgb, var(--node-accent) 12%, #242729);
  border: 1px solid color-mix(in srgb, var(--node-accent) 24%, #293032);
  display: grid;
  place-items: center;
  border-radius: 6px;
  width: 29px;
  height: 29px;
  box-sizing: border-box;
  flex: none;
}
.node-name {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.node-name strong,
.node-name span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.node-name strong {
  font-size: 13px;
  line-height: 15px;
  font-weight: 600;
  letter-spacing: 0.025em;
  white-space: nowrap;
  color: #f0f2ef;
}
.node-name span {
  font: 9px/1.1 var(--canvas-mono);
  letter-spacing: 0.035em;
  color: #a4acac;
  white-space: nowrap;
}
.preview-toggle {
  margin-left: auto;
  flex: none;
  display: grid;
  place-items: center;
  width: 25px;
  height: 25px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #86918d;
  cursor: pointer;
}
.preview-toggle[aria-pressed='true'] {
  color: #abd9c4;
  background: #344139;
}
.preview-toggle:hover,
.preview-toggle:focus-visible {
  color: #d8f4e4;
  background: #3c4942;
}
.preview-toggle:focus-visible {
  outline: 1px solid #9be5cb;
}
.output-row {
  height: var(--output-height);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  background: #ffffff03;
  border-block: 1px solid #ffffff09;
  padding-left: 11px;
}
.ports {
  position: absolute;
  bottom: 7px;
  left: 0;
  right: 0;
}
.port-row {
  position: relative;
  height: var(--row-height);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 10px;
}
.port-row.has-param {
  padding-left: 10px;
  gap: 0;
}
.param-slot {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  cursor: default;
}
.port {
  height: 24px;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: crosshair;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: color-mix(in srgb, var(--port-color) 55%, #d0d5d2);
  font-family: inherit;
  font-size: 11px;
  white-space: nowrap;
  box-sizing: border-box;
  line-height: 1;
}
.port:focus-visible {
  outline: 1px solid var(--port-color);
}
.input-port {
  padding: 0 4px 0 12px;
  flex: 0 0 auto;
}
.input-port.socket-only {
  position: absolute;
  left: -6px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 24px;
  padding: 0;
  z-index: 2;
}
.input-port.socket-only:hover,
.input-port.socket-only:focus-visible,
.input-port.socket-only.port-pending,
.input-port.socket-only.port-related {
  background: transparent;
}
.input-port.socket-only i {
  left: 1.5px;
}
.output-port {
  margin-left: auto;
  padding: 0 12px 0 6px;
}
.port i {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 9px;
  height: 9px;
  box-sizing: border-box;
  border: 2px solid var(--port-color);
  border-radius: 50%;
  background: #232627;
}
.port i.connected {
  background: var(--port-color);
  box-shadow: 0 0 0 2px #232627;
}
.input-port i {
  left: -4.5px;
}
.output-port i {
  right: -4.5px;
}
.component-key {
  font: 600 11px/1 var(--canvas-mono);
}
.port:hover,
.port:focus-visible,
.port-pending,
.port-related {
  color: var(--port-color);
  background: color-mix(in srgb, var(--port-color) 10%, transparent);
}
.port:hover i,
.port:focus-visible i,
.port-pending i,
.port-related i {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--port-color) 35%, transparent);
}
.port-incompatible {
  opacity: 0.24;
  filter: saturate(0.25);
  cursor: not-allowed;
  transition: opacity 0.14s ease;
}
.port-incompatible:hover,
.port-incompatible:focus-visible {
  background: transparent;
}
.port-incompatible:hover i,
.port-incompatible:focus-visible i {
  box-shadow: none;
}
@media (pointer: coarse) {
  .port {
    min-width: 44px;
  }
}
</style>
