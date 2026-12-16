<script setup lang="ts">
/**
 * 右侧栏顶部的实时材质与多渲染目标（MRT）预览面板组件。
 * 同时兼容三种彼此独立的终点节点：
 * - `output`（2D 纹理预览：平面 / 球体）；
 * - `materialOutput`（常规单目标 3D 材质预览：球 / 盒 / 环 / 面 / UV + IBL 环境光）；
 * - `mrtOutput`（多渲染目标 3D 材质预览：额外提供 Target 0..3 与 2×2 四宫格实时检视）。
 */

import { computed } from 'vue'
import { isMaterialOutputKind, type OutputKind } from '../graph'
import {
  PREVIEW_CHANNELS,
  type PreviewChannel,
  type PreviewMode,
} from '../gpu'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import TexturePreview from './TexturePreview.vue'

const props = defineProps<{
  mode: PreviewMode
  resolution: number
  expanded: boolean
  code: string
  enTitle: string
  hasTimeNode: boolean
  playing: boolean
  seconds: number
  lastError: string
  activeOutputKind: OutputKind
  presentOutputs: readonly OutputKind[]
  materialColorConnected: boolean
  channel: PreviewChannel
  envIntensity: number
}>()

const emit = defineEmits<{
  'update:mode': [mode: PreviewMode]
  'update:resolution': [resolution: number]
  'update:expanded': [expanded: boolean]
  'update:channel': [channel: PreviewChannel]
  'update:envIntensity': [value: number]
  'select-output': [kind: OutputKind]
  play: [playing: boolean]
  seek: [seconds: number]
}>()

const is3DMaterialOutput = computed(() => isMaterialOutputKind(props.activeOutputKind))

const outputPillMeta: Record<OutputKind, { short: string; title: string }> = {
  output: { short: '纹理', title: '预览独立「纹理输出」节点' },
  materialOutput: { short: '材质', title: '预览独立常规「材质输出」节点' },
  mrtOutput: { short: 'MRT', title: '预览独立「MRT 材质输出」节点' },
}

const resolutionChoices = [256, 512, 1024, 2048] as const

const pbrShapeChoices: readonly {
  readonly id: PreviewMode
  readonly icon: string
  readonly label: string
  readonly title: string
}[] = [
  { id: 'sphere', icon: 'sphere', label: '球', title: '光滑球体' },
  { id: 'crystal', icon: 'crystal', label: '晶', title: '硬边多切面水晶' },
  { id: 'box', icon: 'box', label: '盒', title: '倒角立方体' },
  { id: 'torus', icon: 'torus', label: '环', title: '扭结圆环' },
  { id: 'cloth', icon: 'cloth', label: '面', title: '倾斜平面' },
  { id: 'plane', icon: 'plane', label: 'UV', title: '2D UV 平面' },
] as const

function onResolutionChange(event: Event): void {
  const select = event.currentTarget
  if (select instanceof HTMLSelectElement) {
    emit('update:resolution', Number(select.value))
  }
}

function onChannelChange(event: Event): void {
  const select = event.currentTarget
  if (select instanceof HTMLSelectElement) {
    emit('update:channel', select.value as PreviewChannel)
  }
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
  <section class="preview-section" :class="{ expanded }">
    <header class="sub-head">
      <div class="title-pair">
        <div class="eyebrow">
          {{
            activeOutputKind === 'mrtOutput'
              ? '3D MRT MATERIAL VIEWER'
              : activeOutputKind === 'materialOutput'
                ? '3D MATERIAL VIEWER'
                : 'TEXTURE VIEWER'
          }}
        </div>
        <h2>
          {{
            activeOutputKind === 'mrtOutput'
              ? 'MRT 材质预览'
              : activeOutputKind === 'materialOutput'
                ? '材质预览'
                : '纹理预览'
          }}
        </h2>
      </div>
      <div class="head-right">
        <div v-if="presentOutputs.length > 1" class="output-target-pills" role="group" aria-label="切换预览终点">
          <button
            v-for="kind in presentOutputs"
            :key="kind"
            type="button"
            :class="{ active: activeOutputKind === kind }"
            :title="outputPillMeta[kind].title"
            @click="emit('select-output', kind)"
          >
            {{ outputPillMeta[kind].short }}
          </button>
        </div>
        <span class="live-tag">
          <span class="status-dot" />
          LIVE
        </span>
      </div>
    </header>

    <div class="preview-frame">
      <TexturePreview :resolution="resolution" :mode="mode" :env-intensity="envIntensity" />
      <div class="frame-mark tl" />
      <div class="frame-mark tr" />
      <div class="frame-mark bl" />
      <div class="frame-mark br" />

      <div
        v-if="
          is3DMaterialOutput &&
          !materialColorConnected &&
          (activeOutputKind === 'materialOutput' || channel === 'target0')
        "
        class="mrt-empty-hint"
      >
        <Icon name="link" :size="15" />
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

      <div v-if="mode === 'plane' && !(activeOutputKind === 'mrtOutput' && channel === 'quad')" class="preview-caption">
        <span>{{ code.replace('—', ' / ') }}</span>
        <strong>{{ enTitle }}</strong>
      </div>
      <button
        class="expand-button"
        :title="expanded ? '收起预览' : '放大预览'"
        :aria-label="expanded ? '收起预览' : '放大预览'"
        @click="emit('update:expanded', !expanded)"
      >
        <Icon :name="expanded ? 'close' : 'expand'" :size="14" />
      </button>
    </div>

    <div class="preview-controls">
      <div v-if="is3DMaterialOutput" class="segmented compact-shapes" aria-label="三维预览模型">
        <button
          v-for="shape in pbrShapeChoices"
          :key="shape.id"
          type="button"
          :class="{ active: mode === shape.id }"
          :aria-pressed="mode === shape.id"
          :title="shape.title"
          @click="emit('update:mode', shape.id)"
        >
          <Icon :name="shape.icon" :size="12" />
          {{ shape.label }}
        </button>
      </div>
      <div v-else class="segmented" aria-label="预览形状">
        <button :class="{ active: mode === 'plane' }" :aria-pressed="mode === 'plane'" @click="emit('update:mode', 'plane')">
          <Icon name="plane" :size="13" />
          平面
        </button>
        <button :class="{ active: mode === 'sphere' }" :aria-pressed="mode === 'sphere'" @click="emit('update:mode', 'sphere')">
          <Icon name="sphere" :size="14" />
          球体
        </button>
      </div>

      <label class="select-wrap">
        <select :value="resolution" aria-label="输出分辨率" @change="onResolutionChange">
          <option v-for="s in resolutionChoices" :key="s" :value="s">{{ s }} px</option>
        </select>
        <Icon name="chevron" :size="12" />
      </label>
    </div>

    <div v-if="is3DMaterialOutput" class="pbr-env-toolbar single-col">
      <label
        v-if="activeOutputKind === 'mrtOutput'"
        class="select-wrap pbr-select"
        title="切换 MRT 渲染目标或 2×2 四宫格检视"
      >
        <select :value="channel" aria-label="MRT 检视目标" @change="onChannelChange">
          <option v-for="ch in PREVIEW_CHANNELS" :key="ch.id" :value="ch.id">{{ ch.label }}</option>
        </select>
        <Icon name="chevron" :size="12" />
      </label>

      <div class="env-intensity-row">
        <div class="env-scrub-shell">
          <Icon name="sun" :size="13" class="env-sun-icon" />
          <ScrubNumberField
            :value="envIntensity"
            label="环境贴图强度"
            inline-label="环境贴图强度"
            :min="0"
            :max="5"
            :step="0.05"
            :soft-range="false"
            show-fill
            aria-label="环境贴图强度"
            title="左右拖动或点击输入以调整 HDR 环境贴图强度（0 – 5，默认 1）"
            @change="emit('update:envIntensity', $event)"
          />
        </div>
        <button
          v-if="Math.abs(envIntensity - 1) > 1e-3"
          type="button"
          class="env-reset-btn"
          title="恢复默认环境贴图强度 (1)"
          aria-label="恢复默认环境贴图强度"
          @click="emit('update:envIntensity', 1)"
        >
          <Icon name="reset" :size="12" />
        </button>
      </div>
    </div>

    <div v-if="hasTimeNode" class="playback" role="group" aria-label="动画播放控制">
      <button
        class="transport"
        :title="playing ? '暂停动画' : '播放动画'"
        :aria-label="playing ? '暂停动画' : '播放动画'"
        @click="emit('play', !playing)"
      >
        <Icon :name="playing ? 'pause' : 'play'" :size="14" />
      </button>
      <span class="playback-label">动画时间</span>
      <label class="time-readout" title="输入秒数以定位到一帧">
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
      <button class="time-reset" title="暂停并归零" aria-label="暂停并归零" @click="emit('seek', 0)">
        <Icon name="rewind" :size="14" />
      </button>
    </div>
    <p v-if="lastError" class="inline-error">{{ lastError }}</p>
  </section>
</template>

<style scoped>
.head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.output-target-pills {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 4px;
  background: #141819;
  border: 1px solid #2e3634;
}
.output-target-pills button {
  height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 10.5px;
  color: #939f98;
}
.output-target-pills button.active {
  background: #2a4236;
  color: #d6f7e5;
  font-weight: 600;
}
.compact-shapes button {
  padding: 0 4.5px;
  gap: 2.5px;
  font-size: 11px;
}
.pbr-env-toolbar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-top: 7px;
}
.pbr-env-toolbar.single-col {
  grid-template-columns: 1fr;
}
.pbr-select select {
  width: 100%;
}
.env-intensity-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.env-scrub-shell {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 28px;
  font-size: 11px;
  --scrub-padding: 0 9px 0 26px;
  --scrub-radius: 4px;
  --scrub-bg: #242927;
  --scrub-bg-hover: #2c3330;
  --scrub-border: #3b433e;
  --scrub-border-hover: #4f5b54;
  --scrub-fill: #346452;
  --scrub-fill-hover: #3e7661;
  --scrub-fill-active: #46856d;
  --scrub-label-color: #cdd7d1;
  --scrub-value-color: #ebf6f0;
  --scrub-mono: var(--mono);
}
.env-sun-icon {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: #96ceb4;
  z-index: 1;
}
.env-reset-btn {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  border: 1px solid #3b433e;
  background: #242927;
  color: #aeb8b2;
}
.env-reset-btn:hover {
  background: #2e3633;
  border-color: #516158;
  color: #e4f4ec;
}
.mrt-empty-hint {
  position: absolute;
  inset: auto 12px 12px 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 6px;
  background: rgba(20, 24, 24, 0.86);
  border: 1px solid #4f3e24;
  color: #ecd09c;
  font-size: 11px;
  pointer-events: none;
  text-align: center;
}
.quad-badge {
  position: absolute;
  padding: 1.5px 5px;
  border-radius: 3px;
  background: rgba(14, 18, 18, 0.76);
  border: 1px solid rgba(126, 196, 168, 0.28);
  color: #cfe8dc;
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
  pointer-events: none;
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
