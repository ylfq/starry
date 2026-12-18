<script setup lang="ts">
/**
 * 工作室主材质实时预览画布组件。
 * 将内部 `<canvas>` 挂载至全局 `GPUService` 主表面，支持容器尺寸自适应、
 * 三维几何体的双轴轨道旋转（yaw + pitch）、滚轮缩放（zoom）、方向键微调与双击复位。
 */

import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { gpuServiceKey, is3DPreviewMode, type PreviewMode } from '../gpu'
import { useSphereRotation } from '../editor/useSphereRotation'

const props = withDefaults(
  defineProps<{
    resolution: number
    mode: PreviewMode
    exposure?: number
    envIntensity?: number
  }>(),
  {
    exposure: 1,
    envIntensity: 1,
  },
)

const frame = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()
const gpu = inject(gpuServiceKey)
if (!gpu) throw new Error('缺少 GPUService 上下文')

let observer: ResizeObserver | undefined

const orbit = useSphereRotation({
  container: frame,
  enabled: () => is3DPreviewMode(props.mode),
  keyStep: 0.16,
  onChange: () => syncSurface(),
})

function syncSurface(): void {
  if (!frame.value || !canvasEl.value) return
  const { clientWidth: w, clientHeight: h } = frame.value
  if (w <= 0 || h <= 0) return
  // 渲染器已启用 4x 硬件 MSAA，将内部 DPR 上限控制在 1.5 可大幅降低高分屏像素填充与带宽占用
  const ratio = Math.min(window.devicePixelRatio || 1, 1.5, props.resolution / Math.max(w, h))
  const width = Math.max(1, Math.round(w * ratio))
  const height = Math.max(1, Math.round(h * ratio))
  gpu!.attachMain(canvasEl.value, width, height, props.mode, orbit.yaw.value, {
    pitch: orbit.pitch.value,
    zoom: orbit.zoom.value,
    exposure: props.exposure,
    envIntensity: props.envIntensity,
  })
}

watch([() => props.mode, () => props.resolution, () => props.exposure, () => props.envIntensity], syncSurface)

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
    :class="{ globe: is3DPreviewMode(mode) }"
    role="img"
    :aria-label="is3DPreviewMode(mode) ? '三维材质预览，拖动旋转、滚轮缩放、双击复位' : '平面纹理预览'"
    v-tip="is3DPreviewMode(mode) ? { text: '三维视窗交互', hint: '拖动旋转 · 滚轮缩放 · 双击复位相机', placement: 'top' } : undefined"
    :tabindex="is3DPreviewMode(mode) ? 0 : undefined"
    @pointerdown="orbit.startDrag"
    @pointermove="orbit.moveDrag"
    @pointerup="orbit.endDrag"
    @pointercancel="orbit.endDrag"
    @lostpointercapture="orbit.endDrag"
    @wheel="orbit.onWheel"
    @dblclick="orbit.onDblClick"
    @keydown="orbit.onKeydown"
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
  background: radial-gradient(circle at 50% 42%, #101827 0%, #070a10 100%);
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
  outline: 2px solid #38e8ff;
  outline-offset: -2px;
}
</style>
