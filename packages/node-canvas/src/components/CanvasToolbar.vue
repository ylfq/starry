<script setup lang="ts">
/**
 * 通用画布悬浮工具栏与连线操作提示浮条。
 */

import type { BaseGraphEdge, PortRef } from '../core/GraphModel'
import { vTip } from '../directives/vTip'
import CanvasIcon from './CanvasIcon.vue'

defineProps<{
  tool: 'pointer' | 'hand'
  zoom: number
  notice: string
  pending: PortRef | undefined
  compatibleCount: number
  selectedWire: BaseGraphEdge | undefined
}>()

const emit = defineEmits<{
  'update:tool': [tool: 'pointer' | 'hand']
  'zoom-in': []
  'zoom-out': []
  'zoom-reset': []
  fit: []
  disconnect: [to: string, input: string]
}>()
</script>

<template>
  <div v-if="notice || pending || selectedWire" class="cable-help" :class="{ 'notice-error': !!notice }" role="status">
    <span v-if="notice">{{ notice }}</span>
    <span v-else-if="pending">
      选择{{ pending.input ? '输出' : '输入' }}端口（{{
        compatibleCount > 0 ? `${compatibleCount} 个兼容` : '当前画布无兼容端口'
      }}）
      <kbd>Esc</kbd>
    </span>
    <button v-else-if="selectedWire" type="button" @click="emit('disconnect', selectedWire.to, selectedWire.input)">
      断开选中连线
    </button>
  </div>
  <div class="canvas-tools" role="toolbar" aria-label="画布工具" @pointerdown.stop>
    <button
      v-tip="{ text: '选择与框选工具', hint: '左键框选 · 中键平移', placement: 'top' }"
      type="button"
      aria-label="选择工具"
      :aria-pressed="tool === 'pointer'"
      @click="emit('update:tool', 'pointer')"
    >
      <CanvasIcon name="pointer" :size="16" />
    </button>
    <button
      v-tip="{ text: '平移画布', hint: '也可中键或按住空格拖动', placement: 'top' }"
      type="button"
      aria-label="平移画布"
      :aria-pressed="tool === 'hand'"
      @click="emit('update:tool', 'hand')"
    >
      <CanvasIcon name="hand" :size="16" />
    </button>
    <i />
    <button v-tip="{ text: '缩小', placement: 'top' }" type="button" aria-label="缩小" @click="emit('zoom-out')">
      <CanvasIcon name="minus" :size="14" />
    </button>
    <button
      v-tip="{ text: '还原至 100%', placement: 'top' }"
      type="button"
      class="zoom-value"
      @click="emit('zoom-reset')"
    >
      {{ Math.round(zoom * 100) }}%
    </button>
    <button v-tip="{ text: '放大', placement: 'top' }" type="button" aria-label="放大" @click="emit('zoom-in')">
      <CanvasIcon name="plus" :size="14" />
    </button>
    <i />
    <button
      v-tip="{ text: '适应画布', shortcut: 'F', placement: 'top' }"
      type="button"
      aria-label="适应画布"
      @click="emit('fit')"
    >
      <CanvasIcon name="fit" :size="16" />
    </button>
  </div>
</template>

<style scoped>
.canvas-tools,
.cable-help {
  position: absolute;
  z-index: 6;
  /* 采用高不透明度深色实底替代 backdrop-filter，避免平移缩放时合成器每帧回读画布执行高斯模糊 */
  background: rgba(11, 17, 28, 0.95);
  border: 1px solid rgba(148, 174, 214, 0.22);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
  border-radius: 8px;
}
.canvas-tools {
  bottom: 14px;
  left: 14px;
  padding: 4px;
  display: flex;
  align-items: center;
  gap: 1px;
  cursor: default;
}
.canvas-tools button,
.cable-help button {
  font: inherit;
  border: 0;
  cursor: pointer;
  border-radius: 5px;
  color: #9bb0ca;
  background: transparent;
  line-height: 1;
}
.canvas-tools button {
  display: grid;
  place-items: center;
  min-width: 26px;
  height: 26px;
  padding: 0 5px;
}
.canvas-tools button:hover,
.cable-help button:hover {
  background: rgba(148, 174, 214, 0.12);
  color: #f4f9ff;
}
.canvas-tools button[aria-pressed='true'] {
  color: #38e8ff;
  background: rgba(56, 232, 255, 0.14);
}
.canvas-tools i {
  height: 14px;
  width: 1px;
  background: rgba(148, 174, 214, 0.18);
  margin: 0 3px;
}
.canvas-tools .zoom-value {
  min-width: 38px;
  font: 10px var(--canvas-mono);
  padding: 0;
  color: #d6e3f5;
}
.canvas-tools button:focus-visible,
.cable-help button:focus-visible {
  outline: 1px solid #38e8ff;
}
.cable-help {
  left: 50%;
  bottom: 62px;
  transform: translateX(-50%);
  padding: 7px 11px;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.3;
  color: #e4f2ff;
  border-color: rgba(56, 232, 255, 0.3);
}
.cable-help.notice-error {
  border-color: rgba(255, 107, 125, 0.45);
  background: rgba(36, 15, 22, 0.9);
  color: #ffc8d0;
}
.cable-help button {
  padding: 3px 7px;
  font-size: 12px;
}
.cable-help kbd {
  padding: 1px 4px;
  margin-left: 4px;
  border: 1px solid rgba(148, 174, 214, 0.28);
  border-radius: 3px;
  font-size: 10px;
}
@container (max-width: 480px) {
  .canvas-tools {
    left: 12px;
    bottom: 12px;
  }
}
@media (pointer: coarse) {
  .canvas-tools button {
    min-width: 33px;
    height: 33px;
  }
}
</style>
