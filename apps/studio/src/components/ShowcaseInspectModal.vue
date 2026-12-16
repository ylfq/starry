<script setup lang="ts">
/**
 * 案例库沉浸式大图预览弹窗。
 * 挂载高优先级 WebGPU 表面（60fps）并自动暂停底层网格重绘，支持平面与多种三维几何体切换、
 * 三维双轴拖拽与滚轮缩放、播放控制、左右切换案例以及一键载入到节点设计台。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { is3DPreviewMode, type PreviewMode, type ShowcaseRenderer } from '../gpu'
import type { ShowcaseCase, ShowcaseId } from '../showcase'
import { useSphereRotation } from '../editor/useSphereRotation'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'

const props = defineProps<{
  item: ShowcaseCase
  index: number
  total: number
  initialMode: PreviewMode
  stats: { nodes: number; edges: number }
  renderer: ShowcaseRenderer
}>()

const emit = defineEmits<{
  close: []
  step: [delta: -1 | 1]
  open: [id: ShowcaseId]
}>()

const isPbrCase = computed(() => props.item.category === 'pbr')
const inspectMode = ref<PreviewMode>(props.item.category === 'pbr' ? 'sphere' : props.initialMode)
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
  if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return { width: 640, height: 640 }
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = Math.max(240, Math.min(960, Math.round(el.clientWidth * dpr)))
  const height = Math.max(240, Math.min(960, Math.round(el.clientHeight * dpr)))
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
        <div class="frame-mark tl" />
        <div class="frame-mark tr" />
        <div class="frame-mark bl" />
        <div class="frame-mark br" />

        <div class="inspect-stage-hud">
          <div class="segmented" aria-label="预览模式">
            <button
              type="button"
              :class="{ active: inspectMode === 'plane' }"
              :aria-pressed="inspectMode === 'plane'"
              @click="inspectMode = 'plane'"
            >
              <Icon name="plane" :size="13" />
              平面
            </button>
            <button
              type="button"
              :class="{ active: inspectMode === 'sphere' }"
              :aria-pressed="inspectMode === 'sphere'"
              @click="inspectMode = 'sphere'"
            >
              <Icon name="sphere" :size="14" />
              球体
            </button>
            <button
              v-if="isPbrCase"
              type="button"
              :class="{ active: inspectMode === 'crystal' }"
              :aria-pressed="inspectMode === 'crystal'"
              @click="inspectMode = 'crystal'"
            >
              <Icon name="crystal" :size="13" />
              水晶
            </button>
            <button
              v-if="isPbrCase"
              type="button"
              :class="{ active: inspectMode === 'box' }"
              :aria-pressed="inspectMode === 'box'"
              @click="inspectMode = 'box'"
            >
              <Icon name="box" :size="13" />
              方块
            </button>
            <button
              v-if="isPbrCase"
              type="button"
              :class="{ active: inspectMode === 'torus' }"
              :aria-pressed="inspectMode === 'torus'"
              @click="inspectMode = 'torus'"
            >
              <Icon name="torus" :size="13" />
              环结
            </button>
          </div>

          <div v-if="item.animated || is3DPreviewMode(inspectMode)" class="hud-transport">
            <button
              type="button"
              class="hud-btn"
              :title="renderer.playing.value ? '暂停 (Space)' : '播放 (Space)'"
              :aria-label="renderer.playing.value ? '暂停' : '播放'"
              @click="renderer.setPlaying(!renderer.playing.value)"
            >
              <Icon :name="renderer.playing.value ? 'pause' : 'play'" :size="13" />
            </button>
            <span class="hud-time">{{ renderer.seconds.value.toFixed(2) }} s</span>
            <button type="button" class="hud-btn" title="时间归零" aria-label="时间归零" @click="renderer.setTime(0)">
              <Icon name="rewind" :size="13" />
            </button>
          </div>

          <span v-if="is3DPreviewMode(inspectMode)" class="sphere-hint">拖动旋转 · 滚轮缩放</span>
        </div>
      </div>

      <aside class="inspect-info">
        <header class="inspect-header">
          <div class="inspect-eyebrow-row">
            <span class="code-badge">{{ item.code }}</span>
            <span v-if="item.animated" class="live-badge">
              <i class="live-pulse" :class="{ paused: !renderer.playing.value }" />
              REALTIME WEBGPU
            </span>
            <span v-else class="static-badge">{{ isPbrCase ? '3D PBR MATERIAL' : 'PROCEDURAL' }}</span>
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
          <div class="inspect-env-scrub">
            <Icon name="sun" :size="13" class="inspect-env-icon" />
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
              @change="envIntensity = $event"
            />
          </div>
          <button
            v-if="Math.abs(envIntensity - 1) > 1e-3"
            type="button"
            class="inspect-env-reset"
            title="恢复默认环境贴图强度 (1)"
            aria-label="恢复默认环境贴图强度"
            @click="envIntensity = 1"
          >
            <Icon name="reset" :size="12" />
          </button>
        </div>

        <dl class="inspect-specs">
          <div>
            <dt>节点规模</dt>
            <dd>{{ stats.nodes }} 节点 · {{ stats.edges }} 连线</dd>
          </div>
          <div>
            <dt>输出模型</dt>
            <dd>{{ isPbrCase ? '独立 PBR 材质输出' : '独立程序化纹理输出' }}</dd>
          </div>
          <div>
            <dt>渲染管线</dt>
            <dd>Three.js TSL / WGSL</dd>
          </div>
        </dl>

        <ul class="tag-list inspect-tags">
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
  background: #080b0cd9;
  backdrop-filter: blur(8px);
}
.inspect-modal {
  width: min(1040px, 100%);
  max-height: min(720px, calc(100dvh - 48px));
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(290px, 340px);
  background: #191d1e;
  border: 1px solid #3a4242;
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 26px 80px #00000099;
}
.inspect-stage {
  position: relative;
  min-height: 380px;
  aspect-ratio: 1;
  max-height: min(720px, calc(100dvh - 48px));
  width: 100%;
  background: #101314;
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
  border-radius: 5px;
  background: #121717d9;
  border: 1px solid #35433c;
  backdrop-filter: blur(6px);
}
.hud-btn {
  width: 22px;
  height: 22px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: #bcebd0;
}
.hud-btn:hover {
  background: #2a3c32;
}
.hud-time {
  font: 11px var(--mono);
  font-variant-numeric: tabular-nums;
  color: #dff5e7;
  min-width: 52px;
  text-align: center;
}
.sphere-hint {
  margin-left: auto;
  font: 10.5px var(--mono);
  color: #d6e2dbcc;
  background: #101415bd;
  border: 1px solid #ffffff20;
  padding: 4px 8px;
  border-radius: 4px;
  backdrop-filter: blur(6px);
}
.inspect-info {
  display: flex;
  flex-direction: column;
  padding: 20px 22px;
  border-left: 1px solid #2d3435;
  background: #1b1f21;
  overflow-y: auto;
}
.inspect-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.inspect-eyebrow-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.code-badge,
.live-badge,
.static-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  font: 9.5px var(--mono);
  letter-spacing: 0.7px;
  backdrop-filter: blur(6px);
}
.code-badge {
  background: #0e1213bd;
  border: 1px solid #ffffff1c;
  color: #e9f0ec;
}
.live-badge {
  background: #13281ed1;
  border: 1px solid #59a87f6e;
  color: #b7f5d2;
}
.live-pulse {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7df5b6;
  box-shadow: 0 0 8px #7df5b6;
  animation: live-blink 1.6s ease-in-out infinite;
}
.live-pulse.paused {
  animation: none;
  opacity: 0.45;
  box-shadow: none;
}
@keyframes live-blink {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.8);
  }
}
.static-badge {
  background: #141819c7;
  border: 1px solid #ffffff17;
  color: #b6c0ba;
}
.inspect-titles {
  margin-top: 16px;
}
.inspect-titles h2 {
  font-size: 22px;
  line-height: 1.25;
  color: #f1f6f3;
}
.inspect-en {
  margin-top: 4px;
  font: 11.5px var(--mono);
  color: var(--card-tint);
}
.inspect-desc {
  margin-top: 14px;
  font-size: 12.5px;
  line-height: 1.72;
  color: #b1bbb5;
}
.inspect-env-bar {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.inspect-env-scrub {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 28px;
  font-size: 11.5px;
  --scrub-padding: 0 10px 0 27px;
  --scrub-radius: 5px;
  --scrub-bg: #222729;
  --scrub-bg-hover: #2a3133;
  --scrub-border: #343d3e;
  --scrub-border-hover: #495658;
  --scrub-fill: #315f4e;
  --scrub-fill-hover: #3b715d;
  --scrub-fill-active: #44816a;
  --scrub-label-color: #cdd7d1;
  --scrub-value-color: #eef8f2;
  --scrub-mono: var(--mono);
}
.inspect-env-icon {
  position: absolute;
  left: 8.5px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: #96ceb4;
  z-index: 1;
}
.inspect-env-reset {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 5px;
  border: 1px solid #343d3e;
  background: #222729;
  color: #aeb8b2;
}
.inspect-env-reset:hover {
  background: #2c3436;
  border-color: #4d5c5e;
  color: #e4f4ec;
}
.inspect-specs {
  margin: 18px 0 0;
  padding: 14px 0;
  border-top: 1px solid #2c3334;
  border-bottom: 1px solid #2c3334;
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
  color: #88938d;
}
.inspect-specs dd {
  margin: 0;
  font: 11.5px var(--mono);
  color: #d8e1dc;
  text-align: right;
}
.tag-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tag-list li {
  font: 10px var(--mono);
  color: #b7c2bc;
  background: #222728;
  border: 1px solid #32393a;
  padding: 2px 7px;
  border-radius: 4px;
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
  border-radius: 5px;
  border: 1px solid #343c3d;
  background: #23282a;
  color: #cad3cd;
  font-size: 11.5px;
}
.nav-step-btn:hover:enabled {
  background: #2c3335;
  border-color: #495455;
}
.nav-counter {
  font: 10.5px var(--mono);
  color: #8f9b94;
}
.inspect-open-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 38px;
  width: 100%;
  font-size: 13px;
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
    border-top: 1px solid #2d3435;
  }
}
@media (max-width: 600px) {
  .inspect-backdrop {
    padding: 12px;
  }
}
</style>
