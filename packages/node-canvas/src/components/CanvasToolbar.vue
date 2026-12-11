<script setup lang="ts">
/**
 * 通用画布悬浮工具栏与连线操作提示浮条。
 */

import type { BaseGraphEdge, PortRef } from '../core/GraphModel'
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
      type="button"
      title="选择与框选工具（左键框选，中键平移）"
      aria-label="选择工具"
      :aria-pressed="tool === 'pointer'"
      @click="emit('update:tool', 'pointer')"
    >
      <CanvasIcon name="pointer" :size="16" />
    </button>
    <button
      type="button"
      title="平移画布（也可中键或空格拖动）"
      aria-label="平移画布"
      :aria-pressed="tool === 'hand'"
      @click="emit('update:tool', 'hand')"
    >
      <CanvasIcon name="hand" :size="16" />
    </button>
    <i />
    <button type="button" title="缩小" aria-label="缩小" @click="emit('zoom-out')">
      <CanvasIcon name="minus" :size="14" />
    </button>
    <button type="button" class="zoom-value" title="还原至 100%" @click="emit('zoom-reset')">
      {{ Math.round(zoom * 100) }}%
    </button>
    <button type="button" title="放大" aria-label="放大" @click="emit('zoom-in')">
      <CanvasIcon name="plus" :size="14" />
    </button>
    <i />
    <button type="button" title="适应画布" aria-label="适应画布" @click="emit('fit')">
      <CanvasIcon name="fit" :size="16" />
    </button>
  </div>
</template>

<style scoped>
.canvas-tools,
.cable-help {
  position: absolute;
  z-index: 6;
  background: #212425;
  border: 1px solid #393d3e;
  box-shadow: 0 4px 14px #0003;
  border-radius: 8px;
}
.canvas-tools {
  bottom: 18px;
  left: 18px;
  padding: 5px;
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
  border-radius: 4px;
  color: #b6bdbb;
  background: transparent;
  line-height: 1;
}
.canvas-tools button {
  display: grid;
  place-items: center;
  min-width: 27px;
  height: 27px;
  padding: 0 5px;
}
.canvas-tools button:hover,
.cable-help button:hover {
  background: #383e3e;
  color: #fff;
}
.canvas-tools button[aria-pressed='true'] {
  color: #9be5cb;
  background: #34423e;
}
.canvas-tools i {
  height: 15px;
  width: 1px;
  background: #414645;
  margin: 0 3px;
}
.canvas-tools .zoom-value {
  min-width: 36px;
  font: 10px var(--canvas-mono);
  padding: 0;
  color: #d2d7d5;
}
.canvas-tools button:focus-visible,
.cable-help button:focus-visible {
  outline: 1px solid #9be5cb;
}
.cable-help {
  left: 50%;
  bottom: 70px;
  transform: translateX(-50%);
  padding: 7px 10px;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.3;
  color: #d9e4de;
}
.cable-help.notice-error {
  border-color: #7c4242;
  background: #2b1a1b;
  color: #f6c2be;
}
.cable-help button {
  padding: 3px 7px;
  font-size: 12px;
}
.cable-help kbd {
  padding: 1px 4px;
  margin-left: 4px;
  border: 1px solid #54605a;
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
