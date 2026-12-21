<script setup lang="ts">
/**
 * 案例库沉浸式大图预览弹窗。
 * 挂载高优先级 WebGPU 表面（60fps）并自动暂停底层网格重绘，支持平面与多种三维几何体切换、
 * 三维双轴拖拽与滚轮缩放、播放控制、环境光调节、左右切换案例以及一键载入到节点设计台。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { is3DPreviewMode, type PreviewMode, type ShowcaseRenderer } from '../gpu'
import type { ShowcaseCase, ShowcaseId } from '../showcase'
import { PBR_SHAPE_CHOICES } from '../editor/PreviewShapes'
import { useSphereRotation } from '../editor/useSphereRotation'
import EnvIntensityControl from './EnvIntensityControl.vue'
import Icon from './Icon.vue'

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

const isPbrCase = computed(() => props.item.category === 'pbr' || props.item.category === 'aggregate')
const shapeChoices = PBR_SHAPE_CHOICES
const inspectMode = ref<PreviewMode>(props.item.category === 'pbr' ? 'sphere' : props.initialMode)
const outputModelLabel = computed(() => {
  if (props.stats.hasMrt) return 'MRT 多目标物理材质'
  if (props.stats.aggregates > 0) return `自定义节点 (${props.stats.aggregates}) + 3D 着色器`
  return '3D PBR 材质输出'
})
const envIntensity = ref(1)
const modalStage = ref<HTMLDivElement>()
const modalCanvas = ref<HTMLCanvasElement>()
let modalResizeObserver: ResizeObserver | undefined

const orbit = useSphereRotation({
  container: modalStage,
  enabled: () => is3DPreviewMode(inspectMode.value),
  keyStep: 0.2,
  onChange: (yaw, reason, pitch, zoom) => {
    props.renderer.update('modal', {
      yaw,
      pitch,
      zoom,
      autoSpin: (reason === 'drag-end' || reason === 'reset') && is3DPreviewMode(inspectMode.value),
    })
  },
})

function measureModal(): { width: number; height: number } {
  const el = modalStage.value
  if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return { width: 560, height: 560 }
  // 配合硬件 4x MSAA，控制 DPR<=1.5 与 800px 上限以降低 60fps 沉浸预览时的显卡负载
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  const width = Math.max(240, Math.min(800, Math.round(el.clientWidth * dpr)))
  const height = Math.max(240, Math.min(800, Math.round(el.clientHeight * dpr)))
  return { width, height }
}

function syncModalSurface(): void {
  if (!modalCanvas.value) return
  const { width, height } = measureModal()
  props.renderer.attach('modal', props.item.id, modalCanvas.value, {
    width,
    height,
    mode: inspectMode.value,
    yaw: orbit.yaw.value,
    pitch: orbit.pitch.value,
    zoom: orbit.zoom.value,
    envIntensity: envIntensity.value,
    autoSpin: is3DPreviewMode(inspectMode.value) && !orbit.dragging.value,
    visible: true,
    priority: 0,
  })
}

watch(
  () => props.item.id,
  () => {
    if (props.item.category === 'pbr' && inspectMode.value === 'plane') {
      inspectMode.value = 'sphere'
    }
    orbit.reset()
    syncModalSurface()
  },
)

watch(inspectMode, () => {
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
    modalResizeObserver = new ResizeObserver(syncModalSurface)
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

        <div class="inspect-stage-hud">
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
            <span class="hud-time">{{ renderer.seconds.value.toFixed(2) }} s</span>
            <button
              v-tip="{ text: '时间归零', placement: 'top' }"
              type="button"
              class="hud-btn"
              aria-label="时间归零"
              @click="renderer.setTime(0)"
            >
              <Icon name="rewind" :size="13" />
            </button>
          </div>

          <span v-if="is3DPreviewMode(inspectMode)" class="sphere-hint">拖动旋转 · 滚轮缩放</span>
        </div>
      </div>

      <aside class="inspect-info">
        <header class="inspect-header">
          <div class="inspect-badge-row">
            <span class="showcase-badge code-badge">{{ item.code }}</span>
            <span v-if="item.animated" class="showcase-badge live-badge">
              <i class="live-pulse" :class="{ paused: !renderer.playing.value }" />
              实时动态
            </span>
            <span v-else class="showcase-badge static-badge">
              {{ stats.aggregates > 0 ? '自定义节点着色器' : '3D PBR 材质' }}
            </span>
          </div>
          <button type="button" class="icon-button" aria-label="关闭预览" @click="emit('close')">
            <Icon name="close" :size="17" />
          </button>
        </header>

        <div class="inspect-titles">
          <h2>{{ item.title }}</h2>
          <p class="inspect-en">{{ item.en }}</p>
        </div>

        <p class="inspect-desc">{{ item.description }}</p>

        <div v-if="isPbrCase" class="inspect-env-bar">
          <EnvIntensityControl v-model="envIntensity" inline-label="环境贴图强度" />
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
  padding: 24px;
  background: rgba(4, 7, 13, 0.88);
}
.inspect-modal {
  width: min(1040px, 100%);
  max-height: min(720px, calc(100dvh - 48px));
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(290px, 340px);
  background: #0d1320;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow:
    0 30px 90px rgba(0, 0, 0, 0.82),
    0 0 0 1px rgba(56, 232, 255, 0.08);
}
.inspect-stage {
  position: relative;
  min-height: 380px;
  aspect-ratio: 1;
  max-height: min(720px, calc(100dvh - 48px));
  width: 100%;
  background: #070a10;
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
.inspect-stage-hud {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  z-index: 2;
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
  background: rgba(8, 12, 20, 0.78);
  border: 1px solid var(--border);
  padding: 4px 8px;
  border-radius: 4px;
}
.inspect-info {
  display: flex;
  flex-direction: column;
  padding: 20px 22px;
  border-left: 1px solid var(--border);
  background: #0c121e;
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
.inspect-titles {
  margin-top: 16px;
}
.inspect-titles h2 {
  font-size: 21px;
  line-height: 1.25;
  color: var(--text-1);
}
.inspect-en {
  margin-top: 4px;
  font: 11px var(--mono);
  color: var(--card-tint);
}
.inspect-desc {
  margin-top: 14px;
  font-size: 12.5px;
  line-height: 1.72;
  color: var(--text-2);
}
.inspect-env-bar {
  margin-top: 14px;
}
.inspect-specs {
  margin: 18px 0 0;
  padding: 14px 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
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
  height: 30px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11.5px;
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
  height: 36px;
  width: 100%;
  font-size: 12.5px;
}
@media (max-width: 900px) {
  .inspect-modal {
    grid-template-columns: 1fr;
    max-height: calc(100dvh - 30px);
    overflow-y: auto;
  }
  .inspect-stage {
    min-height: 280px;
    max-height: 48vh;
    aspect-ratio: 4 / 3;
  }
  .inspect-info {
    border-left: 0;
    border-top: 1px solid var(--border);
  }
}
@media (max-width: 600px) {
  .inspect-backdrop {
    padding: 12px;
  }
}
</style>
