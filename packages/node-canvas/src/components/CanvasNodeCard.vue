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
  KNOT_DIAMETER,
  cardHeightFromCounts,
  type CanvasLayoutMetrics,
} from '../core/LayoutEngine'
import type { Point } from '../core/WirePath'
import { vPortTip } from '../directives/vPortTip'
import { vTip } from '../directives/vTip'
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

const isKnot = computed(() => props.meta.shape === 'knot')
const knotInput = computed(() => props.meta.inputs[0])
const knotOutput = computed(() => props.meta.outputs[0])
const knotConnected = computed(() =>
  Boolean(knotInput.value && props.connectedInputs?.has(knotInput.value.key)),
)
const knotColor = computed(() => {
  const typeId = knotOutput.value?.typeId ?? knotInput.value?.typeId
  return typeId ? portStyle(typeId).color : props.meta.accentColor
})
const knotTip = computed<PortTipContent | undefined>(() => {
  const out = knotOutput.value
  const inp = knotInput.value
  const typeId = out?.typeId ?? inp?.typeId
  if (!typeId) return undefined
  const style = portStyle(typeId)
  return {
    label: knotConnected.value ? '中继点' : '中继点（未连接）',
    typeId,
    typeName: style.name,
    codeLabel: style.codeLabel ?? style.badge,
    color: style.color,
    description: knotConnected.value
      ? '拖动圆点可整理连线走线；右侧可扇出多路下游；Delete 溶解保留数据流，Shift+Delete 彻底删除'
      : '未连接输入，当前输出该类型的零值',
  }
})

const cardHeight = computed(() =>
  isKnot.value
    ? KNOT_DIAMETER
    : cardHeightFromCounts(props.meta.outputs.length, props.meta.inputs.length, props.metrics ?? DEFAULT_LAYOUT_METRICS),
)

function portStyle(typeId: string) {
  return props.adapter.resolvePortStyle(typeId)
}

function outputPortLabel(port: RenderOutputPort): string {
  return port.label || portStyle(port.typeId).badge
}

function outputPortTip(port: RenderOutputPort): PortTipContent {
  const style = portStyle(port.typeId)
  const hint = props.adapter.resolvePortHint?.(props.node, 'out', port.key) ?? undefined
  return {
    label: outputPortLabel(port),
    typeId: port.typeId,
    typeName: style.name,
    codeLabel: style.codeLabel ?? style.badge,
    color: style.color,
    description: port.description,
    hint,
  }
}

function inputPortTip(port: RenderInputPort): PortTipContent {
  const style = portStyle(port.typeId)
  const hint = props.adapter.resolvePortHint?.(props.node, 'in', port.key) ?? undefined
  return {
    label: port.label,
    typeId: port.typeId,
    typeName: style.name,
    codeLabel: style.codeLabel ?? style.badge,
    color: style.color,
    description: port.description,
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
  <!-- 中继点（knot）极简 14px 圆点外观：输入锚点在左缘、输出锚点在右缘、未连接时为空心圆 -->
  <section
    v-if="isKnot"
    class="graph-node graph-knot"
    tabindex="0"
    :data-node-id="node.id"
    :class="{ selected, moving, connected: knotConnected }"
    :aria-label="knotConnected ? '中继点' : '中继点（未连接）'"
    :style="{
      transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
      width: KNOT_DIAMETER + 'px',
      height: KNOT_DIAMETER + 'px',
      '--knot-color': knotColor,
      '--port-color': knotColor,
    }"
    v-port-tip="knotTip"
    @pointerdown.stop="emit('begin-drag', $event)"
    @focus.self="emit('select-for-edit')"
    @keydown="onNodeKeydown"
  >
    <button
      v-if="knotInput"
      type="button"
      class="port knot-port knot-in"
      :data-port-node="node.id"
      :data-input="knotInput.key"
      :data-port-type="knotInput.typeId"
      :class="portStates({ id: node.id, input: knotInput.key })"
      :aria-pressed="samePort(pendingPort, { id: node.id, input: knotInput.key })"
      :aria-label="'中继点输入'"
      @pointerenter="emit('hover-port', { id: node.id, input: knotInput.key })"
      @pointerleave="emit('hover-port', undefined)"
      @focus="emit('focus-port', { id: node.id, input: knotInput.key })"
      @blur="emit('focus-port', undefined)"
      @pointerdown="emit('start-port', $event, { id: node.id, input: knotInput.key })"
      @click="!$event.detail && emit('activate-port', { id: node.id, input: knotInput.key })"
      @contextmenu.prevent.stop="emit('disconnect', knotInput.key)"
    />
    <span class="knot-dot" :class="{ connected: knotConnected }" aria-hidden="true" />
    <button
      v-if="knotOutput"
      type="button"
      class="port knot-port knot-out"
      :data-port-node="node.id"
      :data-output="knotOutput.key"
      :data-port-type="knotOutput.typeId"
      :class="portStates({ id: node.id, output: knotOutput.key })"
      :aria-pressed="samePort(pendingPort, { id: node.id, output: knotOutput.key })"
      :aria-label="'中继点输出'"
      @pointerenter="emit('hover-port', { id: node.id, output: knotOutput.key })"
      @pointerleave="emit('hover-port', undefined)"
      @focus="emit('focus-port', { id: node.id, output: knotOutput.key })"
      @blur="emit('focus-port', undefined)"
      @pointerdown="emit('start-port', $event, { id: node.id, output: knotOutput.key })"
      @click="!$event.detail && emit('activate-port', { id: node.id, output: knotOutput.key })"
    />
  </section>

  <section
    v-else
    class="graph-node"
    tabindex="0"
    :data-node-id="node.id"
    :class="{ selected, moving }"
    :aria-label="meta.title"
    :style="{
      transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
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
      <div
        v-tip="{ text: meta.title, badge: meta.subtitle, accent: meta.accentColor }"
        class="node-name"
      >
        <strong>{{ meta.title }}</strong>
        <span v-if="meta.subtitle">{{ meta.subtitle }}</span>
      </div>
      <button
        v-if="meta.showPreviewToggle !== false"
        v-tip="meta.previewEnabled ? '隐藏节点预览' : '显示节点预览'"
        class="preview-toggle"
        type="button"
        :aria-pressed="Boolean(meta.previewEnabled)"
        :aria-label="(meta.previewEnabled ? '隐藏' : '显示') + meta.title + '预览'"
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
        <span class="component-key">{{ outputPortLabel(port) }}</span>
        <i :class="{ connected: connectedOutputs?.has(port.key) }" />
      </button>
    </div>

    <div class="ports">
      <div
        v-for="port in meta.inputs"
        :key="port.key"
        class="port-row"
        :class="{ 'has-param': !!port.hasParam, portless: !!port.portless }"
        :data-port-node="port.portless ? undefined : node.id"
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
          v-port-tip="inputPortTip(port)"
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
  left: 0;
  top: 0;
  z-index: 1;
  box-sizing: border-box;
  border-radius: 8px;
  background: linear-gradient(180deg, #131b2b 0%, #0e1421 100%);
  color: #ecf3fc;
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--node-accent) 44%, rgba(148, 174, 214, 0.22)),
    inset 0 0 0 1px rgba(148, 174, 214, 0.18),
    0 8px 20px rgba(0, 0, 0, 0.42);
  cursor: grab;
  outline: none;
}
.graph-node.selected,
.graph-node:focus-visible {
  z-index: 2;
  box-shadow:
    inset 0 0 0 1.5px #38e8ff,
    0 0 0 3px rgba(56, 232, 255, 0.14),
    0 12px 28px rgba(0, 0, 0, 0.55);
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
  background: color-mix(in srgb, var(--node-accent) 13%, #0b101b);
  border: 1px solid color-mix(in srgb, var(--node-accent) 30%, rgba(148, 174, 214, 0.14));
  display: grid;
  place-items: center;
  border-radius: 6px;
  width: 28px;
  height: 28px;
  box-sizing: border-box;
  flex: none;
}
.node-name {
  display: grid;
  gap: 2.5px;
  min-width: 0;
}
.node-name strong,
.node-name span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.node-name strong {
  font-size: 12.5px;
  line-height: 15px;
  font-weight: 620;
  letter-spacing: 0.02em;
  white-space: nowrap;
  color: #f1f6fd;
}
.node-name span {
  font: 9.5px/1.2 var(--canvas-mono);
  letter-spacing: 0.02em;
  color: #7b8fa9;
  white-space: nowrap;
}
.preview-toggle {
  margin-left: auto;
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #6f829c;
  cursor: pointer;
}
.preview-toggle[aria-pressed='true'] {
  color: #38e8ff;
  background: rgba(56, 232, 255, 0.12);
}
.preview-toggle:hover,
.preview-toggle:focus-visible {
  color: #e6fbff;
  background: rgba(56, 232, 255, 0.2);
}
.preview-toggle:focus-visible {
  outline: 1px solid #38e8ff;
}
.output-row {
  height: var(--output-height);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  background: rgba(6, 9, 16, 0.48);
  border-block: 1px solid rgba(148, 174, 214, 0.11);
  padding-left: 11px;
}
.ports {
  position: absolute;
  bottom: var(--bottom-padding, 7px);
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
  color: color-mix(in srgb, var(--port-color) 55%, #dce6f5);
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
  background: #0e1421;
}
.port i.connected {
  background: var(--port-color);
  box-shadow:
    0 0 0 2px #0e1421,
    0 0 6px color-mix(in srgb, var(--port-color) 65%, transparent);
}
.input-port i {
  left: -4.5px;
}
.output-port i {
  right: -4.5px;
}
.component-key {
  font: inherit;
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

/* ── 中继点（knot）14px 圆点样式 ── */
.graph-knot {
  border-radius: 50%;
  background: transparent;
  box-shadow: none;
  display: grid;
  place-items: center;
  overflow: visible;
}
.graph-knot.selected,
.graph-knot:focus-visible {
  box-shadow: none;
}
.knot-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  box-sizing: border-box;
  border: 2.5px solid var(--knot-color);
  background: #0b101b;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.55);
  transition:
    transform 0.12s ease,
    box-shadow 0.12s ease,
    background-color 0.12s ease;
  pointer-events: none;
}
.knot-dot.connected {
  background: var(--knot-color);
  box-shadow:
    0 0 0 2px #0b101b,
    0 0 8px color-mix(in srgb, var(--knot-color) 65%, transparent);
}
.graph-knot:hover .knot-dot {
  transform: scale(1.16);
}
.graph-knot.selected .knot-dot,
.graph-knot:focus-visible .knot-dot {
  box-shadow:
    0 0 0 2px #0b101b,
    0 0 0 4px rgba(56, 232, 255, 0.72),
    0 0 12px color-mix(in srgb, var(--knot-color) 72%, transparent);
}
.knot-port {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 10px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  background: transparent;
  z-index: 2;
}
.knot-port:hover,
.knot-port:focus-visible,
.knot-port.port-pending,
.knot-port.port-related {
  background: color-mix(in srgb, var(--knot-color) 18%, transparent);
}
.knot-in {
  left: -8px;
}
.knot-out {
  right: -8px;
}
</style>
