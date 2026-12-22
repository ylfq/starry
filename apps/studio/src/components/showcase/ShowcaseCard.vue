<script setup lang="ts">
/**
 * 案例库单张高清材质卡片组件。
 * 以高分辨率全出血 WebGPU 预览舞台为核心，静态案例保持零帧消耗的清晰定格，
 * 动态案例仅在鼠标悬停期间激活实时 60fps 渲染并点亮动态状态提示；
 * 右下角支持随时切换当前卡片的封面渲染几何体，点击画面或右上角按钮进入沉浸检视弹窗。
 */

import { computed, type ComponentPublicInstance } from 'vue'
import type { PreviewMode } from '../../gpu/types'
import type { ShowcaseCase, ShowcaseId } from '../../showcase'
import { PBR_SHAPE_CHOICES } from '../../editor/preview/PreviewShapes'
import Icon from '../common/Icon.vue'

const props = defineProps<{
  item: ShowcaseCase
  coverMode: PreviewMode
  active: boolean
  ready: boolean
  failed: boolean
  hovered: boolean
  stats: { nodes: number; edges: number; aggregates?: number }
  bindStage: (el: Element | ComponentPublicInstance | null) => void
  bindCanvas: (el: Element | ComponentPublicInstance | null) => void
}>()

const emit = defineEmits<{
  inspect: [id: ShowcaseId]
  open: [id: ShowcaseId]
  hover: [id: ShowcaseId, hovered: boolean]
  'update:coverMode': [id: ShowcaseId, mode: PreviewMode]
}>()

const shapeChoices = PBR_SHAPE_CHOICES
const currentShape = computed(
  () => shapeChoices.find(shape => shape.id === props.coverMode) ?? shapeChoices[0]!,
)

function onPointerEnter(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  emit('hover', props.item.id, true)
}

function onPointerLeave(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  emit('hover', props.item.id, false)
}
</script>

<template>
  <article
    class="showcase-card"
    :class="{ active, hovered, animated: item.animated }"
    :style="{ '--card-tint': item.tint }"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
  >
    <div
      :ref="bindStage"
      class="card-stage"
      role="button"
      tabindex="0"
      :aria-label="'沉浸预览 ' + item.title"
      @click="emit('inspect', item.id)"
      @keydown.enter.prevent="emit('inspect', item.id)"
      @keydown.space.prevent="emit('inspect', item.id)"
    >
      <canvas :ref="bindCanvas" class="card-canvas" :class="{ ready }" />
      <div v-if="!ready" class="card-skeleton" aria-hidden="true">
        <span>{{ failed ? '着色器编译失败' : '正在编译 WGSL…' }}</span>
      </div>

      <div class="stage-scrim" aria-hidden="true" />

      <div v-if="active" class="stage-top">
        <span class="showcase-badge editing-badge">
          <Icon name="check" :size="10" :stroke="2.5" />
          当前编辑
        </span>
      </div>

      <button
        v-tip="'沉浸预览'"
        type="button"
        class="stage-expand"
        aria-label="沉浸预览"
        @click.stop="emit('inspect', item.id)"
      >
        <Icon name="expand" :size="13" />
      </button>

      <div class="stage-bottom">
        <span class="stage-code">
          <i class="tint-dot" aria-hidden="true" />
          {{ item.code }}
        </span>

        <div class="stage-cover-dock" @click.stop @keydown.stop>
          <span class="cover-shape-pill" aria-hidden="true">
            <Icon :name="currentShape.icon" :size="11" />
            {{ currentShape.label }}
          </span>
          <div class="cover-shape-picker" role="group" :aria-label="item.title + ' 预览几何'">
            <button
              v-for="shape in shapeChoices"
              :key="shape.id"
              v-tip="{ text: shape.label, placement: 'top' }"
              type="button"
              class="cover-shape-btn"
              :class="{ active: coverMode === shape.id }"
              :aria-label="shape.label"
              :aria-pressed="coverMode === shape.id"
              @click.stop="emit('update:coverMode', item.id, shape.id)"
            >
              <Icon :name="shape.icon" :size="12" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="card-body">
      <div class="card-head">
        <div class="card-titles">
          <h2>{{ item.title }}</h2>
          <small>{{ item.en }}</small>
        </div>
        <button
          v-tip="'载入到设计台编辑'"
          type="button"
          class="open-chip"
          @click="emit('open', item.id)"
        >
          <span>打开</span>
          <Icon name="arrow-up-right" :size="13" />
        </button>
      </div>

      <p class="card-desc">{{ item.description }}</p>

      <footer class="card-meta">
        <ul class="showcase-tags" aria-label="技术标签">
          <li v-for="tag in item.tags" :key="tag">{{ tag }}</li>
        </ul>
        <span
          v-tip="`${stats.nodes} 个节点 · ${stats.edges} 条连线${stats.aggregates ? ` · 含 ${stats.aggregates} 个自定义节点` : ''}`"
          class="node-stat"
        >
          {{ stats.aggregates ? `${stats.aggregates} 自定义 · ` : '' }}{{ stats.nodes }} 节点
        </span>
      </footer>
    </div>
  </article>
</template>

<style scoped>
.showcase-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  overflow: hidden;
  background: linear-gradient(180deg, #0e1422 0%, #0a0f19 100%);
  border: 1px solid rgba(148, 174, 214, 0.13);
  box-shadow:
    0 12px 28px rgba(0, 0, 0, 0.42),
    inset 0 1px 0 rgba(255, 255, 255, 0.04);
  transition:
    transform 0.22s cubic-bezier(0.16, 1, 0.3, 1),
    border-color 0.22s ease,
    box-shadow 0.22s ease;
}

.showcase-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 1px;
  z-index: 3;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 6%,
    color-mix(in srgb, var(--card-tint) 65%, transparent) 50%,
    transparent 94%
  );
  opacity: 0;
  transition: opacity 0.22s ease;
}

.showcase-card:hover {
  transform: translateY(-3px);
  border-color: color-mix(in srgb, var(--card-tint) 48%, rgba(148, 174, 214, 0.34));
  box-shadow:
    0 20px 44px rgba(0, 0, 0, 0.62),
    0 0 0 1px color-mix(in srgb, var(--card-tint) 18%, transparent),
    0 8px 28px -12px color-mix(in srgb, var(--card-tint) 38%, transparent);
}

.showcase-card:hover::before {
  opacity: 1;
}

.showcase-card.active {
  border-color: rgba(56, 232, 255, 0.62);
  box-shadow:
    0 16px 36px rgba(0, 0, 0, 0.54),
    0 0 24px rgba(56, 232, 255, 0.16);
}

.card-stage {
  position: relative;
  isolation: isolate;
  aspect-ratio: 1;
  background: radial-gradient(
    circle at 30% 24%,
    color-mix(in srgb, var(--card-tint) 22%, #0c1220),
    #06090f 78%
  );
  overflow: hidden;
  cursor: pointer;
  outline: none;
}

.card-stage:focus-visible {
  box-shadow: inset 0 0 0 2px var(--accent);
}

.card-canvas {
  display: block;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 0.26s ease;
}

.card-canvas.ready {
  opacity: 1;
}

.stage-scrim {
  position: absolute;
  inset: auto 0 0 0;
  height: 46%;
  pointer-events: none;
  z-index: 1;
  background: linear-gradient(180deg, rgba(6, 9, 15, 0) 0%, rgba(6, 9, 15, 0.72) 100%);
}

.card-skeleton {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  pointer-events: none;
  background: linear-gradient(
    115deg,
    transparent 20%,
    color-mix(in srgb, var(--card-tint) 14%, transparent) 50%,
    transparent 80%
  );
  background-size: 220% 100%;
  animation: skeleton-sweep 1.5s linear infinite;
}

.card-skeleton span {
  font: 10px var(--mono);
  letter-spacing: 0.05em;
  color: var(--text-2);
  padding: 4px 9px;
  border-radius: 5px;
  background: rgba(7, 10, 16, 0.84);
  border: 1px solid var(--border);
}

@keyframes skeleton-sweep {
  from {
    background-position: 120% 0;
  }
  to {
    background-position: -120% 0;
  }
}

.stage-top {
  position: absolute;
  top: 11px;
  left: 11px;
  right: 46px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  pointer-events: none;
  z-index: 2;
}

.stage-expand {
  position: absolute;
  top: 11px;
  right: 11px;
  z-index: 2;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: rgba(7, 10, 16, 0.78);
  border: 1px solid rgba(148, 174, 214, 0.24);
  color: #dbe8f8;
  opacity: 0.72;
  transition:
    opacity 0.16s ease,
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.showcase-card:hover .stage-expand,
.stage-expand:focus-visible {
  opacity: 1;
  background: rgba(11, 20, 34, 0.94);
  border-color: var(--accent-border);
  color: var(--accent);
}

.stage-bottom {
  position: absolute;
  left: 11px;
  right: 11px;
  bottom: 10px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
}

.stage-code {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  background: rgba(7, 10, 16, 0.82);
  border: 1px solid rgba(148, 174, 214, 0.16);
  font: 500 9.5px/1 var(--mono);
  letter-spacing: 0.06em;
  color: #cddcf0;
}

.tint-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--card-tint);
  box-shadow: 0 0 8px color-mix(in srgb, var(--card-tint) 65%, transparent);
}

.stage-cover-dock {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  pointer-events: auto;
}

.cover-shape-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  background: rgba(7, 10, 16, 0.82);
  border: 1px solid rgba(148, 174, 214, 0.16);
  font: 500 10px/1 var(--mono);
  color: #b8cae0;
  transition: opacity 0.15s ease;
}

.cover-shape-picker {
  position: absolute;
  right: 0;
  bottom: 0;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  background: rgba(7, 10, 16, 0.94);
  border: 1px solid rgba(148, 174, 214, 0.24);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
  opacity: 0;
  pointer-events: none;
  transform: translateY(3px);
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.showcase-card:hover .cover-shape-pill,
.stage-cover-dock:focus-within .cover-shape-pill {
  opacity: 0;
}

.showcase-card:hover .cover-shape-picker,
.stage-cover-dock:focus-within .cover-shape-picker {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0);
}

.cover-shape-btn {
  width: 22px;
  height: 20px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--text-2);
  transition:
    background-color 0.12s ease,
    color 0.12s ease;
}

.cover-shape-btn:hover {
  background: rgba(148, 174, 214, 0.14);
  color: var(--text-1);
}

.cover-shape-btn.active {
  background: var(--accent-bg-strong);
  color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent-border);
}

.card-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 14px 16px 13px;
  gap: 10px;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.card-titles {
  min-width: 0;
}

.card-titles h2 {
  font-size: 15px;
  line-height: 1.28;
  font-weight: 650;
  letter-spacing: 0.01em;
  color: #f1f6fd;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-titles small {
  display: block;
  margin-top: 2px;
  font: 10px/1.35 var(--mono);
  color: color-mix(in srgb, var(--card-tint) 58%, #8ea4c0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.open-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid rgba(148, 174, 214, 0.18);
  background: rgba(18, 27, 42, 0.85);
  color: #d0dfef;
  font-size: 11.5px;
  font-weight: 560;
  transition:
    background 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.showcase-card:hover .open-chip {
  border-color: rgba(56, 232, 255, 0.36);
  background: rgba(16, 42, 56, 0.85);
  color: #dffbff;
}

.open-chip:hover {
  background: linear-gradient(135deg, #4df0ff 0%, #1ec8e8 100%) !important;
  border-color: transparent !important;
  color: #04131c !important;
  box-shadow: 0 0 16px rgba(56, 232, 255, 0.28);
}

.card-desc {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-meta {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 174, 214, 0.09);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.card-meta .showcase-tags {
  min-width: 0;
  flex: 1;
}

.node-stat {
  flex: none;
  font: 10px/1.3 var(--mono);
  color: var(--text-3);
  white-space: nowrap;
}

@media (hover: none) {
  .cover-shape-pill {
    display: none;
  }
  .cover-shape-picker {
    position: static;
    opacity: 1;
    pointer-events: auto;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .card-skeleton {
    animation: none;
  }
}
</style>
