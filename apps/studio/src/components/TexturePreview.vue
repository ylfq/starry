<script setup lang="ts">
/**
 * 工作室主材质实时预览画布组件。
 * 将内部 `<canvas>` 挂载至全局 `GPUService` 主表面，支持容器尺寸自适应与球体模式拖拽/方向键旋转。
 */

import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { gpuServiceKey, type PreviewMode } from '../gpu'
import { useSphereRotation } from '../editor/useSphereRotation'

const props = defineProps<{ resolution: number; mode: PreviewMode }>()

const frame = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()
const gpu = inject(gpuServiceKey)
if (!gpu) throw new Error('缺少 GPUService 上下文')

let observer: ResizeObserver | undefined

const sphere = useSphereRotation({
  container: frame,
  enabled: () => props.mode === 'sphere',
  keyStep: 0.16,
  onChange: () => syncSurface(),
})

function syncSurface(): void {
  if (!frame.value || !canvasEl.value) return
  const { clientWidth: w, clientHeight: h } = frame.value
  if (w <= 0 || h <= 0) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2, props.resolution / Math.max(w, h))
  const width = Math.max(1, Math.round(w * ratio))
  const height = Math.max(1, Math.round(h * ratio))
  gpu!.attachMain(canvasEl.value, width, height, props.mode, sphere.yaw.value)
}

watch([() => props.mode, () => props.resolution], syncSurface)

onMounted(() => {
  observer = new ResizeObserver(syncSurface)
  if (frame.value) observer.observe(frame.value)
  syncSurface()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  gpu.detachMain(canvasEl.value)
})
</script>

<template>
  <div
    ref="frame"
    class="texture-preview"
    :class="{ globe: mode === 'sphere' }"
    role="img"
    :aria-label="mode === 'sphere' ? '球体纹理预览，拖动或使用左右方向键旋转' : '平面纹理预览'"
    :tabindex="mode === 'sphere' ? 0 : undefined"
    :title="mode === 'sphere' ? '拖动以旋转球体' : undefined"
    @pointerdown="sphere.startDrag"
    @pointermove="sphere.moveDrag"
    @pointerup="sphere.endDrag"
    @pointercancel="sphere.endDrag"
    @lostpointercapture="sphere.endDrag"
    @keydown="sphere.onKeydown"
  >
    <canvas ref="canvasEl" />
  </div>
</template>

<style scoped>
.texture-preview {
  display: block;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #171817;
}
.texture-preview canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.texture-preview.globe {
  cursor: grab;
  touch-action: none;
}
.texture-preview.globe:active {
  cursor: grabbing;
}
.texture-preview:focus-visible {
  outline: 2px solid #a1ffd3;
  outline-offset: -2px;
}
</style>
