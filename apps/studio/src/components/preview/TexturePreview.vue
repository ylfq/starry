<script setup lang="ts">
/**
 * 工作室主材质实时预览画布组件。
 * 将内部 `<canvas>` 挂载至全局 `GPUService` 主表面，支持容器尺寸与 DPR 自适应、
 * 基于 WebGPU 帧耗时的动态分辨率缩放与静止满清恢复、三维几何体双轴轨道旋转（yaw + pitch）、
 * 滚轮缩放（zoom）、方向键微调与双击复位。
 */

import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ADAPTIVE_IDLE_SETTLE_MS,
  AdaptiveResolutionController,
  applyDynamicResolutionScale,
  computeBasePreviewSize,
  type PreviewResolutionMetrics,
} from '../../editor/preview/AdaptiveResolution'
import { ADAPTIVE_RESOLUTION_VALUE, type PreviewResolutionSetting } from '../../editor/preview/PreviewShapes'
import { watchDevicePixelRatio } from '../../editor/preview/useDevicePixelRatio'
import { useSphereRotation } from '../../editor/preview/useSphereRotation'
import {
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  gpuServiceKey,
  is3DPreviewMode,
  type PreviewMode,
  type ToneMappingMode,
} from '../../gpu'

const props = withDefaults(
  defineProps<{
    resolution: PreviewResolutionSetting
    mode: PreviewMode
    playing?: boolean
    envIntensity?: number
    toneMapping?: ToneMappingMode
    exposure?: number
  }>(),
  {
    playing: false,
    envIntensity: 1,
    toneMapping: DEFAULT_TONE_MAPPING,
    exposure: DEFAULT_EXPOSURE,
  },
)

const emit = defineEmits<{
  'update:metrics': [metrics: PreviewResolutionMetrics]
}>()

const frame = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()
const squareCssSide = ref(0)
const isFixedSquare = computed(() => props.resolution !== ADAPTIVE_RESOLUTION_VALUE)
const canvasStyle = computed<Record<string, string> | undefined>(() => {
  if (!isFixedSquare.value || squareCssSide.value <= 0) return undefined
  const px = `${squareCssSide.value}px`
  return { width: px, height: px }
})
const gpu = inject(gpuServiceKey)
if (!gpu) throw new Error('缺少 GPUService 上下文')

const adaptive = new AdaptiveResolutionController()

let observer: ResizeObserver | undefined
let stopWatchDpr: (() => void) | null = null
let unsubMainFrame: (() => void) | null = null
let settleTimer = 0
let lastBaseWidth = 0
let lastBaseHeight = 0
let lastMetricsStamp = ''

function clearSettleTimer(): void {
  if (settleTimer) {
    window.clearTimeout(settleTimer)
    settleTimer = 0
  }
}

function scheduleSettle(delayMs = ADAPTIVE_IDLE_SETTLE_MS): void {
  clearSettleTimer()
  if (props.resolution !== ADAPTIVE_RESOLUTION_VALUE) return
  settleTimer = window.setTimeout(() => {
    settleTimer = 0
    if (props.resolution !== ADAPTIVE_RESOLUTION_VALUE || orbit.dragging.value) return
    if (!props.playing || adaptive.reason === 'interactive' || adaptive.isInteracting) {
      if (adaptive.settleToFull()) {
        syncSurface(false)
      }
    }
  }, delayMs)
}

const orbit = useSphereRotation({
  container: frame,
  enabled: () => is3DPreviewMode(props.mode),
  keyStep: 0.16,
  onChange: (_yaw, reason) => {
    if (props.resolution === ADAPTIVE_RESOLUTION_VALUE) {
      if (reason === 'drag-start') {
        clearSettleTimer()
        adaptive.beginInteraction()
      } else if (reason === 'drag-move') {
        clearSettleTimer()
      } else if (reason === 'wheel' || reason === 'key') {
        clearSettleTimer()
        adaptive.beginInteraction()
        scheduleSettle(ADAPTIVE_IDLE_SETTLE_MS)
      } else if (reason === 'drag-end' || reason === 'reset') {
        adaptive.endInteraction()
        scheduleSettle()
      }
    }
    syncSurface(reason === 'drag-move' || reason === 'wheel' || reason === 'key')
  },
})

function reportMetrics(metrics: PreviewResolutionMetrics): void {
  const stamp = `${metrics.width}|${metrics.height}|${metrics.baseWidth}|${metrics.baseHeight}|${metrics.cssWidth}|${metrics.cssHeight}|${metrics.dpr.toFixed(2)}|${metrics.ssaaRatio.toFixed(2)}|${metrics.scale.toFixed(3)}|${metrics.reason}`
  if (stamp === lastMetricsStamp) return
  lastMetricsStamp = stamp
  emit('update:metrics', metrics)
}

function syncSurface(interactive = false): void {
  if (!frame.value || !canvasEl.value) return
  const { clientWidth: cssWidth, clientHeight: cssHeight } = frame.value
  if (cssWidth <= 0 || cssHeight <= 0) return

  const dpr = window.devicePixelRatio || 1
  const isAuto = props.resolution === ADAPTIVE_RESOLUTION_VALUE
  squareCssSide.value = isAuto ? 0 : Math.max(1, Math.floor(Math.min(cssWidth, cssHeight)))
  const base = computeBasePreviewSize(cssWidth, cssHeight, dpr, props.resolution)

  // 视窗发生大幅尺寸跳变（如展开/收起大图预览）时重置历史耗时基线，以满清状态重新评估负载
  if (
    isAuto &&
    !orbit.dragging.value &&
    lastBaseWidth > 0 &&
    (Math.abs(base.width - lastBaseWidth) > 96 || Math.abs(base.height - lastBaseHeight) > 96)
  ) {
    clearSettleTimer()
    adaptive.reset(false)
  }
  lastBaseWidth = base.width
  lastBaseHeight = base.height

  let width = base.width
  let height = base.height
  let scale = 1
  let reason: PreviewResolutionMetrics['reason'] = 'fixed'

  if (isAuto) {
    const scaled = applyDynamicResolutionScale(base.width, base.height, adaptive.scale)
    width = scaled.width
    height = scaled.height
    scale = scaled.appliedScale
    reason = scale < 0.999 ? adaptive.reason : 'viewport'
  }

  gpu!.attachMain(canvasEl.value, width, height, props.mode, orbit.yaw.value, {
    pitch: orbit.pitch.value,
    zoom: orbit.zoom.value,
    envIntensity: props.envIntensity,
    toneMapping: props.toneMapping,
    exposure: props.exposure,
    interactive,
  })

  reportMetrics({
    width,
    height,
    baseWidth: base.width,
    baseHeight: base.height,
    cssWidth: Math.round(cssWidth),
    cssHeight: Math.round(cssHeight),
    dpr,
    ssaaRatio: base.ssaaRatio * scale,
    scale,
    isScaledDown: isAuto && scale < 0.999,
    reason,
  })
}

watch(
  () => props.resolution,
  () => {
    clearSettleTimer()
    adaptive.reset(false)
    syncSurface(false)
  },
)

watch(
  () => props.playing,
  isPlaying => {
    if (!isPlaying && props.resolution === ADAPTIVE_RESOLUTION_VALUE && adaptive.isScaledDown && !orbit.dragging.value) {
      scheduleSettle(60)
    }
  },
)

watch(() => props.mode, () => syncSurface(false))

onMounted(() => {
  observer = new ResizeObserver(() => syncSurface(false))
  if (frame.value) observer.observe(frame.value)
  stopWatchDpr = watchDevicePixelRatio(() => syncSurface(false))

  unsubMainFrame = gpu.onMainFrame(frameMetrics => {
    if (props.resolution !== ADAPTIVE_RESOLUTION_VALUE) return
    const changed = adaptive.recordFrame({
      now: frameMetrics.timestamp,
      cpuMs: frameMetrics.cpuMs,
      rafDelayMs: frameMetrics.rafDelayMs,
      workMs: frameMetrics.workMs,
      intervalMs: frameMetrics.intervalMs,
      reason: frameMetrics.reason,
      programSwitched: frameMetrics.programSwitched,
      playing: props.playing,
    })
    if (changed) {
      syncSurface(false)
    }
    if (adaptive.isScaledDown) {
      if (!orbit.dragging.value && (!props.playing || adaptive.reason === 'interactive')) {
        scheduleSettle()
      }
    } else if (!orbit.dragging.value && frameMetrics.reason === 'interactive') {
      // 参数滑块等非指针轨道交互结束后及时释放单向锁，恢复后续动画期自适应能力
      scheduleSettle()
    }
  })

  syncSurface(false)
})

onBeforeUnmount(() => {
  clearSettleTimer()
  stopWatchDpr?.()
  stopWatchDpr = null
  unsubMainFrame?.()
  unsubMainFrame = null
  observer?.disconnect()
  gpu.detachMain(canvasEl.value)
})

function resetView(): void {
  orbit.reset(true)
}

function setView(pose: {
  yaw?: number | undefined
  pitch?: number | undefined
  zoom?: number | undefined
  reset?: boolean | undefined
}): void {
  if (pose.reset) {
    orbit.reset(true)
    return
  }
  orbit.setPose(pose)
}

defineExpose({ resetView, setView })
</script>

<template>
  <div
    ref="frame"
    class="texture-preview"
    :class="{ globe: is3DPreviewMode(mode), 'is-square': isFixedSquare }"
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
    <canvas ref="canvasEl" :style="canvasStyle" />
  </div>
</template>

<style scoped>
.texture-preview {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: radial-gradient(circle at 50% 42%, #101827 0%, #070a10 100%);
}
.texture-preview.is-square {
  background: radial-gradient(circle at 50% 50%, #0d1422 0%, #060910 100%);
}
.texture-preview canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.texture-preview.is-square canvas {
  flex: none;
  box-shadow:
    0 0 0 1px rgba(148, 174, 214, 0.2),
    0 12px 32px rgba(0, 0, 0, 0.45);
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
