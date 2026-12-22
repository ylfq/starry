<script setup lang="ts">
/**
 * 案例库沉浸式高清大图预览弹窗。
 * 挂载高优先级 WebGPU 表面（60fps + 2× SSAA 超采样）并自动暂停底层网格重绘，
 * 支持平面与多种三维几何体切换、三维双轴拖拽与滚轮缩放、播放控制、环境光调节、
 * 左右切换案例以及一键载入到节点设计台。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { is3DPreviewMode, isRotatablePreviewMode, type PreviewMode, type ShowcaseRenderer } from '../../gpu'
import type { ShowcaseCase, ShowcaseId } from '../../showcase'
import { computeBasePreviewSize } from '../../editor/preview/AdaptiveResolution'
import { ADAPTIVE_RESOLUTION_VALUE, PBR_SHAPE_CHOICES } from '../../editor/preview/PreviewShapes'
import { useSphereRotation } from '../../editor/preview/useSphereRotation'
import EnvIntensityControl from '../common/EnvIntensityControl.vue'
import Icon from '../common/Icon.vue'

const props = defineProps<{
  item: ShowcaseCase
  index: number
  total: number
  initialMode: PreviewMode
  stats: { nodes: number; edges: number; aggregates: number; hasMrt: boolean }
  renderer: ShowcaseRenderer
}>()

const emit = defineEmits<{
  close: []
  step: [delta: -1 | 1]
  open: [id: ShowcaseId]
}>()

const isPbrCase = computed(
  () => props.item.category === 'pbr' || props.item.category === 'aggregate' || props.item.coverMode !== 'plane',
)
const shapeChoices = PBR_SHAPE_CHOICES
const inspectMode = ref<PreviewMode>(props.initialMode)
const canAutoSpin = (mode: PreviewMode) => isRotatablePreviewMode(mode)
const outputModelLabel = computed(() => {
  if (props.stats.hasMrt) return 'MRT 多目标物理材质'
  if (props.stats.aggregates > 0) return `自定义节点 (${props.stats.aggregates}) + 3D 着色器`
  return '3D PBR 材质输出'
})
const envIntensity = ref(1)
const modalStage = ref<HTMLDivElement>()
const modalCanvas = ref<HTMLCanvasElement>()
const modalResolution = ref<{ width: number; height: number; ssaaRatio: number } | null>(null)
let modalResizeObserver: ResizeObserver | undefined

const resolutionLabel = computed(() => {
  const m = modalResolution.value
  if (!m) return ''
  const dims = `${m.width}×${m.height}`
  return m.ssaaRatio > 1.05 ? `${dims} · ${Number(m.ssaaRatio.toFixed(1))}× SSAA` : dims
})

/** 沉浸弹窗 3D 预览默认缩放系数，为带顶点置换的几何体与底部 HUD 留出舒适视觉边距。 */
const MODAL_3D_BASE_ZOOM = 0.85

const orbit = useSphereRotation({
  container: modalStage,
  enabled: () => is3DPreviewMode(inspectMode.value),
  keyStep: 0.2,
  syncYaw: () => props.renderer.getSurfaceYaw('modal'),
  onChange: (yaw, reason, pitch, zoom) => {
    const autoSpinPatch =
      reason === 'drag-start' || reason === 'drag-move'
        ? { autoSpin: false }
        : reason === 'drag-end' || reason === 'reset'
          ? { autoSpin: canAutoSpin(inspectMode.value) }
          : {}
    props.renderer.update('modal', {
      yaw,
      pitch,
      zoom: zoom * MODAL_3D_BASE_ZOOM,
      ...autoSpinPatch,
    })
  },
})

function measureModal(): { width: number; height: number; ssaaRatio: number } {
  const el = modalStage.value
  if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) {
    return { width: 1024, height: 1024, ssaaRatio: 1 }
  }
  const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
  const sized = computeBasePreviewSize(el.clientWidth, el.clientHeight, rawDpr || 1, ADAPTIVE_RESOLUTION_VALUE)
  return { width: sized.width, height: sized.height, ssaaRatio: sized.ssaaRatio }
}

function syncModalSurface(): void {
  if (!modalCanvas.value) return
  const measured = measureModal()
  modalResolution.value = measured
  props.renderer.attach('modal', props.item.id, modalCanvas.value, {
    width: measured.width,
    height: measured.height,
    mode: inspectMode.value,
    yaw: orbit.yaw.value,
    pitch: orbit.pitch.value,
    zoom: orbit.zoom.value * MODAL_3D_BASE_ZOOM,
    envIntensity: envIntensity.value,
    autoSpin: canAutoSpin(inspectMode.value) && !orbit.dragging.value,
    visible: true,
    priority: 0,
  })
}

function onModalResize(): void {
  if (!modalCanvas.value) return
  const measured = measureModal()
  modalResolution.value = measured
  props.renderer.update('modal', {
    width: measured.width,
    height: measured.height,
  })
}

let syncingItem = false

watch(
  () => props.item.id,
  () => {
    syncingItem = true
    inspectMode.value = props.initialMode
    orbit.reset()
    syncModalSurface()
    syncingItem = false
  },
)

watch(inspectMode, () => {
  if (syncingItem) return
  orbit.reset()
  syncModalSurface()
})

watch(envIntensity, next => {
  props.renderer.update('modal', { envIntensity: next })
})

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    if (is3DPreviewMode(inspectMode.value)) orbit.nudge(-0.2)
    else emit('step', -1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    if (is3DPreviewMode(inspectMode.value)) orbit.nudge(0.2)
    else emit('step', 1)
  } else if (event.key === ' ') {
    event.preventDefault()
    props.renderer.setPlaying(!props.renderer.playing.value)
  }
}

onMounted(() => {
  props.renderer.setModalActive(true)
  if (modalStage.value) {
    modalResizeObserver = new ResizeObserver(onModalResize)
    modalResizeObserver.observe(modalStage.value)
  }
  syncModalSurface()
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  modalResizeObserver?.disconnect()
  modalResizeObserver = undefined
  props.renderer.detach('modal', modalCanvas.value)
  props.renderer.setModalActive(false)
})
</script>

<template>
  <div
    class="inspect-backdrop"
    role="dialog"
    aria-modal="true"
    :aria-label="item.title + ' 实时预览'"
    @click.self="emit('close')"
  >
    <div class="inspect-modal" :style="{ '--card-tint': item.tint }">
      <div
        ref="modalStage"
        class="inspect-stage"
        :class="{ globe: is3DPreviewMode(inspectMode) }"
        @pointerdown="orbit.startDrag"
        @pointermove="orbit.moveDrag"
        @pointerup="orbit.endDrag"
        @pointercancel="orbit.endDrag"
        @lostpointercapture="orbit.endDrag"
        @wheel="orbit.onWheel"
        @dblclick="orbit.onDblClick"
      >
        <canvas
          ref="modalCanvas"
          class="inspect-canvas"
          :class="{ ready: renderer.readyIds.value.has(item.id) }"
        />
        <div v-if="!renderer.readyIds.value.has(item.id)" class="inspect-stage-state" role="status">
          <span>{{ renderer.failedIds.value.has(item.id) ? '着色器编译失败' : '正在编译 WGSL…' }}</span>
        </div>

        <span v-if="resolutionLabel" class="stage-res-pill">
          <i class="res-dot" aria-hidden="true" />
          {{ resolutionLabel }}
        </span>

        <div
          class="inspect-stage-hud"
          data-no-orbit
          @pointerdown.stop
          @wheel.stop
          @dblclick.stop
        >
          <div class="segmented" aria-label="预览模式">
            <button
              v-for="shape in shapeChoices"
              :key="shape.id"
              v-tip="{ text: shape.title, placement: 'top' }"
              type="button"
              :class="{ active: inspectMode === shape.id }"
              :aria-pressed="inspectMode === shape.id"
              @click="inspectMode = shape.id"
            >
              <Icon :name="shape.icon" :size="13" />
              {{ shape.label }}
            </button>
          </div>

          <div v-if="item.animated || is3DPreviewMode(inspectMode)" class="hud-transport">
            <button
              v-tip="{ text: renderer.playing.value ? '暂停' : '播放', shortcut: 'Space', placement: 'top' }"
              type="button"
              class="hud-btn"
              :aria-label="renderer.playing.value ? '暂停' : '播放'"
              @click="renderer.setPlaying(!renderer.playing.value)"
            >
              <Icon :name="renderer.playing.value ? 'pause' : 'play'" :size="13" />
            </button>
            <span v-if="item.animated" class="hud-time">{{ renderer.seconds.value.toFixed(2) }} s</span>
            <button
              v-if="item.animated"
              v-tip="{ text: '时间归零', placement: 'top' }"
              type="button"
              class="hud-btn"
              aria-label="时间归零"
              @click="renderer.setTime(0)"
            >
              <Icon name="rewind" :size="13" />
            </button>
          </div>

          <span v-if="is3DPreviewMode(inspectMode)" class="sphere-hint">拖动旋转 · 滚轮缩放 · 双击复位</span>
        </div>
      </div>

      <aside class="inspect-info">
        <header class="inspect-header">
          <div class="inspect-badge-row">
            <span class="showcase-badge code-badge">{{ item.code }}</span>
            <span
              v-if="item.animated"
              class="showcase-badge live-badge"
              :class="{ active: renderer.playing.value }"
            >
              <i class="live-pulse" :class="{ paused: !renderer.playing.value }" />
              {{ renderer.playing.value ? '实时动态' : '已暂停' }}
            </span>
            <span v-else class="showcase-badge static-badge">
              {{ stats.aggregates > 0 ? '自定义节点着色器' : '3D PBR 材质' }}
            </span>
          </div>
          <button type="button" class="inspect-close-btn" aria-label="关闭预览" @click="emit('close')">
            <Icon name="close" :size="16" />
          </button>
        </header>

        <div class="inspect-titles">
          <h2>{{ item.title }}</h2>
          <p class="inspect-en">{{ item.en }}</p>
        </div>

        <p class="inspect-desc">{{ item.description }}</p>

        <div v-if="isPbrCase" class="inspect-env-bar">
          <EnvIntensityControl v-model="envIntensity" inline-label="HDR 环境光强度" />
        </div>

        <dl class="inspect-specs">
          <div>
            <dt>节点规模</dt>
            <dd>
              {{ stats.nodes }} 节点 · {{ stats.edges }} 连线{{
                stats.aggregates > 0 ? ` · ${stats.aggregates} 自定义` : ''
              }}
            </dd>
          </div>
          <div>
            <dt>输出模型</dt>
            <dd>{{ outputModelLabel }}</dd>
          </div>
        </dl>

        <ul class="showcase-tags inspect-tags">
          <li v-for="tag in item.tags" :key="tag">{{ tag }}</li>
        </ul>

        <div class="inspect-footer">
          <div class="inspect-nav">
            <button type="button" class="nav-step-btn" :disabled="total <= 1" @click="emit('step', -1)">
              <Icon name="left" :size="14" />
              上一个
            </button>
            <span class="nav-counter">{{ index + 1 }} / {{ total }}</span>
            <button type="button" class="nav-step-btn" :disabled="total <= 1" @click="emit('step', 1)">
              下一个
              <Icon name="right" :size="14" />
            </button>
          </div>

          <button type="button" class="primary inspect-open-btn" @click="emit('open', item.id)">
            <Icon name="nodes" :size="15" />
            载入到设计台编辑
            <Icon name="arrow-up-right" :size="15" />
          </button>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.inspect-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(4, 7, 13, 0.88);
}

.inspect-modal {
  --stage-side: min(740px, calc(100dvh - 46px), calc(100vw - 390px));
  width: calc(var(--stage-side) + 344px + 2px);
  height: calc(var(--stage-side) + 2px);
  max-width: 100%;
  display: grid;
  grid-template-columns: var(--stage-side) 344px;
  background: #0b101b;
  border: 1px solid rgba(148, 174, 214, 0.24);
  border-radius: 14px;
  overflow: hidden;
  box-shadow:
    0 32px 96px rgba(0, 0, 0, 0.84),
    0 0 0 1px rgba(56, 232, 255, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.05);
  animation: inspect-modal-in 0.16s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes inspect-modal-in {
  from {
    opacity: 0;
    transform: scale(0.985);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.inspect-stage {
  position: relative;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  aspect-ratio: 1;
  background: #06090f;
  overflow: hidden;
}

.inspect-stage.globe {
  cursor: grab;
  touch-action: none;
}

.inspect-stage.globe:active {
  cursor: grabbing;
}

.inspect-canvas {
  display: block;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 0.2s ease;
}

.inspect-canvas.ready {
  opacity: 1;
}

.inspect-stage-state {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
  z-index: 1;
}

.inspect-stage-state span {
  font: 11px var(--mono);
  letter-spacing: 0.05em;
  color: var(--text-2);
  padding: 6px 12px;
  border-radius: 6px;
  background: rgba(7, 10, 16, 0.86);
  border: 1px solid var(--border);
}

.stage-res-pill {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 6px;
  background: rgba(7, 10, 16, 0.84);
  border: 1px solid rgba(148, 174, 214, 0.2);
  font: 500 10.5px/1 var(--mono);
  font-variant-numeric: tabular-nums;
  color: #cfe0f5;
  pointer-events: none;
}

.res-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

.inspect-stage-hud {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  z-index: 2;
  cursor: default;
}

.hud-transport {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  background: rgba(8, 12, 20, 0.94);
  border: 1px solid var(--border-strong);
}

.hud-btn {
  width: 22px;
  height: 22px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--accent);
}

.hud-btn:hover {
  background: var(--accent-bg-strong);
}

.hud-time {
  font: 11px var(--mono);
  font-variant-numeric: tabular-nums;
  color: #e6fbff;
  min-width: 52px;
  text-align: center;
}

.sphere-hint {
  margin-left: auto;
  font: 10.5px var(--mono);
  color: var(--text-2);
  background: rgba(8, 12, 20, 0.84);
  border: 1px solid var(--border);
  padding: 5px 9px;
  border-radius: 6px;
}

.inspect-info {
  display: flex;
  flex-direction: column;
  padding: 20px 22px;
  border-left: 1px solid rgba(148, 174, 214, 0.14);
  background: linear-gradient(180deg, #0d1320 0%, #0a0f19 100%);
  overflow-y: auto;
}

.inspect-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inspect-badge-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.inspect-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  color: var(--text-2);
  background: rgba(148, 174, 214, 0.06);
  border: 1px solid rgba(148, 174, 214, 0.14);
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.inspect-close-btn:hover {
  background: rgba(148, 174, 214, 0.14);
  border-color: var(--border-strong);
  color: var(--text-1);
}

.inspect-titles {
  margin-top: 18px;
}

.inspect-titles h2 {
  font-size: 22px;
  line-height: 1.24;
  font-weight: 680;
  color: #f3f7fe;
}

.inspect-en {
  margin-top: 4px;
  font: 11px var(--mono);
  color: color-mix(in srgb, var(--card-tint) 72%, #b0c4dd);
}

.inspect-desc {
  margin-top: 14px;
  font-size: 12.5px;
  line-height: 1.72;
  color: var(--text-2);
}

.inspect-env-bar {
  margin-top: 16px;
}

.inspect-specs {
  margin: 18px 0 0;
  padding: 13px 14px;
  border-radius: 9px;
  background: rgba(7, 10, 16, 0.62);
  border: 1px solid rgba(148, 174, 214, 0.12);
  display: grid;
  gap: 10px;
}

.inspect-specs div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.inspect-specs dt {
  font-size: 11.5px;
  color: var(--text-3);
}

.inspect-specs dd {
  margin: 0;
  font: 11.5px var(--mono);
  color: var(--text-1);
  text-align: right;
}

.inspect-tags {
  margin-top: 14px;
}

.inspect-footer {
  margin-top: auto;
  padding-top: 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.inspect-nav {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 8px;
}

.nav-step-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 31px;
  border-radius: 7px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  background: rgba(17, 24, 38, 0.85);
  color: var(--text-2);
  font-size: 11.5px;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.nav-step-btn:hover:enabled {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}

.nav-counter {
  font: 10.5px var(--mono);
  color: var(--text-3);
}

.inspect-open-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 38px;
  width: 100%;
  font-size: 12.5px;
}

@media (max-width: 920px) {
  .inspect-modal {
    width: min(560px, 100%);
    grid-template-columns: 1fr;
    height: auto;
    max-height: calc(100dvh - 30px);
    overflow-y: auto;
  }
  .inspect-stage {
    width: 100%;
    height: auto;
    aspect-ratio: 1;
  }
  .inspect-info {
    border-left: 0;
    border-top: 1px solid rgba(148, 174, 214, 0.14);
  }
}

@media (max-width: 600px) {
  .inspect-backdrop {
    padding: 12px;
  }
}
</style>
