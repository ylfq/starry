<script setup lang="ts">
/**
 * 右侧栏顶部的实时着色器与自定义聚合节点预览视窗组件。
 * 统一承载 3D 常规材质输出、MRT 多目标材质输出以及聚合节点纯运算独立预览，
 * 提供视窗折叠/大图展开、几何体切换、聚合输出端口切换、环境光强度与全局动画时钟控制。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import { isMaterialOutputKind, type AggregatePortDef, type OutputKind } from '../graph'
import { PREVIEW_CHANNELS, type PreviewChannel, type PreviewMode } from '../gpu'
import { buildCustomPropertyTip } from '../editor/PortDescriptions'
import { portTypes } from '../editor/PortTypes'
import { AGGREGATE_SHAPE_CHOICES, PBR_SHAPE_CHOICES, PREVIEW_RESOLUTIONS } from '../editor/PreviewShapes'
import EnvIntensityControl from './EnvIntensityControl.vue'
import Icon from './Icon.vue'
import StudioSelect, { type StudioSelectOption } from './StudioSelect.vue'
import TexturePreview from './TexturePreview.vue'

const props = defineProps<{
  mode: PreviewMode
  resolution: number
  expanded: boolean
  hasTimeNode: boolean
  playing: boolean
  seconds: number
  lastError: string
  activeOutputKind: OutputKind | 'aggregateOutput'
  presentOutputs: readonly OutputKind[]
  materialColorConnected: boolean
  channel: PreviewChannel
  envIntensity: number
  aggregateOutputs?: readonly AggregatePortDef[] | undefined
  aggregateOutputPort?: string | undefined
}>()

const emit = defineEmits<{
  'update:mode': [mode: PreviewMode]
  'update:resolution': [resolution: number]
  'update:expanded': [expanded: boolean]
  'update:channel': [channel: PreviewChannel]
  'update:envIntensity': [value: number]
  'update:aggregateOutputPort': [portKey: string]
  'select-output': [kind: OutputKind]
  play: [playing: boolean]
  seek: [seconds: number]
}>()

const collapsed = ref(false)
const is3DMaterialOutput = computed(() => isMaterialOutputKind(props.activeOutputKind))
const isAggregatePreview = computed(() => props.activeOutputKind === 'aggregateOutput')
const shapeChoices = computed(() => (is3DMaterialOutput.value ? PBR_SHAPE_CHOICES : AGGREGATE_SHAPE_CHOICES))

const outputPillMeta: Record<OutputKind, { short: string; title: string }> = {
  materialOutput: { short: '材质', title: '预览常规「材质输出」节点' },
  mrtOutput: { short: 'MRT', title: '预览「MRT 材质输出」节点' },
}

const resolutionTip = buildCustomPropertyTip({
  label: '渲染与导出分辨率',
  typeId: 'uint',
  description: '设置实时预览表面与 PNG 方形图像离屏导出的像素尺寸',
})

const mrtChannelTip = buildCustomPropertyTip({
  label: 'MRT 检视目标',
  typeId: 'enum',
  codeLabel: 'MRT',
  color: '#38E8FF',
  description: '在主颜色（Target 0）、附加渲染目标（MRT 1 ~ 3）与 2×2 四宫格同屏对比模式之间切换实时视窗画面',
})

const aggregatePortTip = buildCustomPropertyTip({
  label: '自定义输出预览端口',
  typeId: 'enum',
  codeLabel: 'Output',
  color: '#38BDF8',
  description: '选择要实时可视化预览的「自定义输出」端口',
})

const globalClockTip = buildCustomPropertyTip({
  label: '全局动画时钟',
  typeId: 'scalar',
  description: '显示或直接输入当前播放秒数以定位到指定动画帧（驱动时间节点或已启用模拟时钟的自定义输入端口）',
})

const resolutionOptions: readonly StudioSelectOption[] = PREVIEW_RESOLUTIONS.map(s => ({
  value: String(s),
  label: `${s} px`,
}))

const channelOptions: readonly StudioSelectOption[] = PREVIEW_CHANNELS.map(ch => ({
  value: ch.id,
  label: ch.label,
}))

const aggregateOutputOptions = computed<readonly StudioSelectOption[]>(() =>
  (props.aggregateOutputs ?? []).map(port => ({
    value: port.key,
    label: `输出 · ${port.label}`,
    badge: portTypes[port.type].short,
    description: port.description?.trim() || port.key,
    dotColor: portTypes[port.type].color,
  })),
)

function onResolutionChange(nextValue: string): void {
  emit('update:resolution', Number(nextValue))
}

function onChannelChange(nextValue: string): void {
  emit('update:channel', nextValue as PreviewChannel)
}

function onAggregatePortChange(nextKey: string): void {
  emit('update:aggregateOutputPort', nextKey)
}

function onTimeInputChange(event: Event): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) {
    emit('seek', Number(input.value))
  }
}

function onTimeInputEnter(event: KeyboardEvent): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) input.blur()
}
</script>

<template>
  <section class="preview-section" :class="{ expanded, 'is-collapsed': collapsed && !expanded }">
    <header class="sub-head">
      <div class="title-pair">
        <button
          v-if="!expanded"
          v-tip="collapsed ? '展开实时预览视窗' : '收起预览视窗以扩展检查器空间'"
          type="button"
          class="fold-preview-btn"
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <Icon name="chevron" :size="12" :class="{ folded: collapsed }" />
        </button>
        <h2>
          {{
            isAggregatePreview
              ? '自定义节点视窗'
              : activeOutputKind === 'mrtOutput'
                ? 'MRT 材质视窗'
                : '3D 材质视窗'
          }}
        </h2>
      </div>

      <div
        v-if="!isAggregatePreview && presentOutputs.length > 1"
        class="output-target-pills"
        role="group"
        aria-label="切换预览终点"
      >
        <button
          v-for="kind in presentOutputs"
          :key="kind"
          v-tip="outputPillMeta[kind].title"
          type="button"
          :class="{ active: activeOutputKind === kind }"
          @click="emit('select-output', kind)"
        >
          {{ outputPillMeta[kind].short }}
        </button>
      </div>
    </header>

    <template v-if="!collapsed || expanded">
      <div class="preview-frame">
        <TexturePreview :resolution="resolution" :mode="mode" :env-intensity="envIntensity" />

        <div
          v-if="
            is3DMaterialOutput &&
            !materialColorConnected &&
            (activeOutputKind === 'materialOutput' || channel === 'target0')
          "
          class="mrt-empty-hint"
        >
          <Icon name="link" :size="14" />
          <span>
            {{
              activeOutputKind === 'mrtOutput'
                ? '将材质节点的「颜色」连接至 MRT 输出「主颜色」即可渲染'
                : '将材质节点的「颜色」连接至材质输出「颜色」即可渲染'
            }}
          </span>
        </div>

        <template v-if="activeOutputKind === 'mrtOutput' && channel === 'quad'">
          <span class="quad-badge q-tl">T0 主渲染</span>
          <span class="quad-badge q-tr">T1 MRT 1</span>
          <span class="quad-badge q-bl">T2 MRT 2</span>
          <span class="quad-badge q-br">T3 MRT 3</span>
        </template>

        <button
          v-tip="expanded ? '收起预览' : '放大预览'"
          class="expand-button"
          :aria-label="expanded ? '收起预览' : '放大预览'"
          @click="emit('update:expanded', !expanded)"
        >
          <Icon :name="expanded ? 'close' : 'expand'" :size="13" />
        </button>
      </div>

      <div class="preview-controls" :class="{ 'is-3d': is3DMaterialOutput }">
        <div
          class="segmented"
          :class="{ 'compact-shapes': is3DMaterialOutput }"
          :aria-label="is3DMaterialOutput ? '三维预览模型' : '预览形状'"
        >
          <button
            v-for="shape in shapeChoices"
            :key="shape.id"
            v-tip="shape.title"
            type="button"
            :class="{ active: mode === shape.id }"
            :aria-pressed="mode === shape.id"
            @click="emit('update:mode', shape.id)"
          >
            <Icon :name="shape.icon" :size="12" />
            {{ shape.shortLabel }}
          </button>
        </div>

        <div v-if="!is3DMaterialOutput" v-port-tip="resolutionTip" class="select-wrap resolution-wrap">
          <StudioSelect
            class="resolution-select"
            :model-value="String(resolution)"
            :options="resolutionOptions"
            aria-label="输出分辨率"
            align="right"
            :menu-min-width="104"
            mono
            @change="onResolutionChange"
          />
        </div>
      </div>

      <div v-if="isAggregatePreview && (aggregateOutputs?.length ?? 0) > 1" class="pbr-env-toolbar">
        <div v-port-tip="aggregatePortTip" class="select-wrap pbr-select">
          <StudioSelect
            class="pbr-channel-select"
            :model-value="aggregateOutputPort ?? aggregateOutputs?.[0]?.key ?? ''"
            :options="aggregateOutputOptions"
            aria-label="自定义输出预览端口"
            :menu-min-width="200"
            @change="onAggregatePortChange"
          />
        </div>
      </div>

      <div v-if="is3DMaterialOutput" class="pbr-env-toolbar">
        <div
          v-if="activeOutputKind === 'mrtOutput'"
          v-port-tip="mrtChannelTip"
          class="select-wrap pbr-select"
        >
          <StudioSelect
            class="pbr-channel-select"
            :model-value="channel"
            :options="channelOptions"
            aria-label="MRT 检视目标"
            :menu-min-width="200"
            @change="onChannelChange"
          />
        </div>

        <div class="pbr-env-row">
          <EnvIntensityControl
            :model-value="envIntensity"
            compact
            @update:model-value="emit('update:envIntensity', $event)"
          />
          <div v-port-tip="resolutionTip" class="select-wrap resolution-wrap">
            <StudioSelect
              class="resolution-select"
              :model-value="String(resolution)"
              :options="resolutionOptions"
              aria-label="输出分辨率"
              align="right"
              :menu-min-width="104"
              mono
              @change="onResolutionChange"
            />
          </div>
        </div>
      </div>

      <div v-if="hasTimeNode" class="playback" role="group" aria-label="动画播放控制">
        <button
          v-tip="playing ? '暂停动画' : '播放动画'"
          class="transport"
          :aria-label="playing ? '暂停动画' : '播放动画'"
          @click="emit('play', !playing)"
        >
          <Icon :name="playing ? 'pause' : 'play'" :size="13" />
        </button>
        <span class="playback-label">全局时钟</span>
        <label v-port-tip="globalClockTip" class="time-readout">
          <input
            type="number"
            min="0"
            step="0.01"
            aria-label="动画时间（秒）"
            :value="seconds.toFixed(2)"
            @focus="emit('play', false)"
            @change="onTimeInputChange"
            @keydown.enter="onTimeInputEnter"
          />
          <span>s</span>
        </label>
        <button v-tip="'暂停并归零'" class="time-reset" aria-label="暂停并归零" @click="emit('seek', 0)">
          <Icon name="rewind" :size="13" />
        </button>
      </div>

      <p v-if="lastError" class="inline-error">{{ lastError }}</p>
    </template>
  </section>
</template>

<style scoped>
.preview-section.is-collapsed {
  padding-bottom: 10px;
}
.fold-preview-btn {
  width: 20px;
  height: 20px;
  display: inline-grid;
  place-items: center;
  border-radius: 4px;
  color: var(--text-2);
  background: var(--surface);
  border: 1px solid var(--border);
}
.fold-preview-btn:hover {
  color: var(--text-1);
  border-color: var(--border-strong);
}
.fold-preview-btn :deep(svg) {
  transition: transform 0.14s ease;
}
.fold-preview-btn :deep(svg.folded) {
  transform: rotate(-90deg);
}
.output-target-pills {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 4px;
  background: #070a10;
  border: 1px solid var(--border);
}
.output-target-pills button {
  height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 10.5px;
  color: var(--text-2);
}
.output-target-pills button.active {
  background: var(--accent-bg-strong);
  color: #ebfcff;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--accent-border);
}
.preview-controls.is-3d .segmented {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
}
.compact-shapes button {
  justify-content: center;
  padding: 0 4px;
  gap: 3px;
  font-size: 11px;
}
.pbr-env-toolbar {
  display: grid;
  grid-template-columns: 1fr;
  gap: 6px;
  margin-top: 6px;
}
.pbr-env-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
}
.resolution-wrap {
  flex-shrink: 0;
}
.resolution-select {
  min-width: 82px;
  flex-shrink: 0;
}
.pbr-channel-select {
  width: 100%;
}
.mrt-empty-hint {
  position: absolute;
  inset: auto 10px 10px 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(12, 16, 25, 0.9);
  border: 1px solid rgba(246, 189, 75, 0.4);
  color: #fbd88a;
  font-size: 11px;
  pointer-events: none;
  text-align: center;
  z-index: 2;
}
.quad-badge {
  position: absolute;
  padding: 1.5px 6px;
  border-radius: 3px;
  background: rgba(8, 12, 20, 0.8);
  border: 1px solid rgba(56, 232, 255, 0.32);
  color: #dcf8ff;
  font: 600 9.5px var(--mono);
  letter-spacing: 0.04em;
  pointer-events: none;
  z-index: 2;
}
.q-tl {
  top: 7px;
  left: 8px;
}
.q-tr {
  top: 7px;
  left: calc(50% + 6px);
}
.q-bl {
  top: calc(50% + 6px);
  left: 8px;
}
.q-br {
  top: calc(50% + 6px);
  left: calc(50% + 6px);
}
</style>
