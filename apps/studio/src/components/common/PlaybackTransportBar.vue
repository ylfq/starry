<script setup lang="ts">
/**
 * 工作室全局动画时钟播放控制条（纯 props/emits）。
 * 供右侧预览视窗的紧凑侧栏态与放大沉浸控制坞复用。
 */

import { vPortTip } from '@starry/node-canvas'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import { blurOnEnter } from '../../editor/utils/ui'
import Icon from './Icon.vue'

defineProps<{
  playing: boolean
  seconds: number
  expanded?: boolean
}>()

const emit = defineEmits<{
  play: [playing: boolean]
  seek: [seconds: number]
}>()

const globalClockTip = buildCustomPropertyTip({
  label: '全局动画时钟',
  typeId: 'scalar',
  description: '显示或直接输入当前播放秒数以定位到指定动画帧（驱动时间节点或已启用模拟时钟的自定义输入端口）',
})

function onTimeInputChange(event: Event): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) {
    emit('seek', Number(input.value))
  }
}
</script>

<template>
  <div class="playback" :class="{ 'expanded-playback': expanded }" role="group" aria-label="动画播放控制">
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
        @keydown="blurOnEnter"
      />
      <span>s</span>
    </label>
    <button v-tip="'暂停并归零'" class="time-reset" aria-label="暂停并归零" @click="emit('seek', 0)">
      <Icon name="rewind" :size="13" />
    </button>
  </div>
</template>
