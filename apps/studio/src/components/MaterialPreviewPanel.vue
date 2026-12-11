<script setup lang="ts">
/**
 * 右侧栏顶部的实时材质预览面板组件。
 * 包含平面/球体材质视窗、大图展开按钮、分辨率选择器、动画时间轴控制条及内联图形错误提示。
 */

import type { PreviewMode } from '../gpu'
import Icon from './Icon.vue'
import TexturePreview from './TexturePreview.vue'

defineProps<{
  mode: PreviewMode
  resolution: number
  expanded: boolean
  code: string
  enTitle: string
  hasTimeNode: boolean
  playing: boolean
  seconds: number
  lastError: string
}>()

const emit = defineEmits<{
  'update:mode': [mode: PreviewMode]
  'update:resolution': [resolution: number]
  'update:expanded': [expanded: boolean]
  play: [playing: boolean]
  seek: [seconds: number]
}>()

const resolutionChoices = [256, 512, 1024, 2048] as const

function onResolutionChange(event: Event): void {
  const select = event.currentTarget
  if (select instanceof HTMLSelectElement) {
    emit('update:resolution', Number(select.value))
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
        <div class="eyebrow">MATERIAL VIEWER</div>
        <h2>材质预览</h2>
      </div>
      <span class="live-tag">
        <span class="status-dot" />
        LIVE
      </span>
    </header>
    <div class="preview-frame">
      <TexturePreview :resolution="resolution" :mode="mode" />
      <div class="frame-mark tl" />
      <div class="frame-mark tr" />
      <div class="frame-mark bl" />
      <div class="frame-mark br" />
      <div v-if="mode === 'plane'" class="preview-caption">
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
      <div class="segmented" aria-label="预览形状">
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
