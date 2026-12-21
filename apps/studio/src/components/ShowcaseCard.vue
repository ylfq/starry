<script setup lang="ts">
/**
 * 案例库单张材质卡片组件。
 * 展示实时 WebGPU 渲染预览舞台、编译骨架屏、动态/编辑状态角标、节点规模与载入操作；
 * 点击预览画布或右上角放大按钮即可进入沉浸预览弹窗，底部专注呈现「在设计台打开」主动作。
 */

import type { ComponentPublicInstance } from 'vue'
import type { ShowcaseCase, ShowcaseId } from '../showcase'
import Icon from './Icon.vue'

defineProps<{
  item: ShowcaseCase
  active: boolean
  ready: boolean
  failed: boolean
  playing: boolean
  stats: { nodes: number; edges: number; aggregates?: number }
  bindStage: (el: Element | ComponentPublicInstance | null) => void
  bindCanvas: (el: Element | ComponentPublicInstance | null) => void
}>()

const emit = defineEmits<{
  inspect: [id: ShowcaseId]
  open: [id: ShowcaseId]
}>()
</script>

<template>
  <article class="showcase-card" :class="{ active }" :style="{ '--card-tint': item.tint }">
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

      <div class="stage-top">
        <span class="showcase-badge code-badge">{{ item.code }}</span>
        <span v-if="item.animated" class="showcase-badge live-badge">
          <i class="live-pulse" :class="{ paused: !playing }" />
          动态
        </span>
        <span v-else class="showcase-badge static-badge">静态</span>
        <span v-if="active" class="showcase-badge editing-badge">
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
    </div>

    <div class="card-body">
      <div class="card-head">
        <div class="card-titles">
          <h2>{{ item.title }}</h2>
          <small>{{ item.en }}</small>
        </div>
        <span
          v-tip="`${stats.nodes} 个节点 · ${stats.edges} 条连线${stats.aggregates ? ` · 含 ${stats.aggregates} 个自定义节点` : ''}`"
          class="node-count-pill"
        >
          {{ stats.aggregates ? `${stats.aggregates} 自定义 · ` : '' }}{{ stats.nodes }} 节点
        </span>
      </div>

      <p class="card-desc">{{ item.description }}</p>

      <ul class="showcase-tags" aria-label="技术标签">
        <li v-for="tag in item.tags" :key="tag">{{ tag }}</li>
      </ul>

      <div class="card-actions">
        <button type="button" class="card-btn primary-action" @click="emit('open', item.id)">
          <Icon name="nodes" :size="14" />
          在设计台打开
          <Icon name="arrow-up-right" :size="13" />
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.showcase-card {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  overflow: hidden;
  background: linear-gradient(180deg, #101726 0%, #0c121d 100%);
  border: 1px solid var(--border);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.42);
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}
.showcase-card:hover {
  transform: translateY(-2px);
  border-color: color-mix(in srgb, var(--card-tint) 60%, #38e8ff);
  box-shadow:
    0 16px 38px rgba(0, 0, 0, 0.58),
    0 0 0 1px color-mix(in srgb, var(--card-tint) 25%, transparent);
}
.showcase-card.active {
  border-color: var(--accent);
  box-shadow:
    0 14px 32px rgba(0, 0, 0, 0.5),
    0 0 18px rgba(56, 232, 255, 0.18);
}
.card-stage {
  position: relative;
  isolation: isolate;
  aspect-ratio: 4 / 3;
  background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--card-tint) 24%, #0b101b), #070a10 76%);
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
  transition: opacity 0.28s ease;
}
.card-canvas.ready {
  opacity: 1;
}
.card-skeleton {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
  background: linear-gradient(
    115deg,
    transparent 20%,
    color-mix(in srgb, var(--card-tint) 16%, transparent) 50%,
    transparent 80%
  );
  background-size: 220% 100%;
  animation: skeleton-sweep 1.5s linear infinite;
}
.card-skeleton span {
  font: 10px var(--mono);
  letter-spacing: 0.05em;
  color: var(--text-2);
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(8, 12, 20, 0.72);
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
  top: 10px;
  left: 10px;
  right: 44px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  pointer-events: none;
  z-index: 2;
}
.stage-expand {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 2;
  width: 26px;
  height: 26px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  background: rgba(8, 12, 20, 0.76);
  border: 1px solid rgba(148, 174, 214, 0.26);
  color: #ecf4ff;
  opacity: 0.88;
  transition:
    opacity 0.15s ease,
    background-color 0.15s ease,
    border-color 0.15s ease;
}
.card-stage:hover .stage-expand,
.stage-expand:focus-visible {
  opacity: 1;
  background: rgba(16, 28, 44, 0.92);
  border-color: var(--accent-border);
  color: var(--accent);
}
.card-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 14px 16px 15px;
  gap: 10px;
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.card-titles h2 {
  font-size: 15.5px;
  line-height: 1.25;
  font-weight: 660;
  color: var(--text-1);
}
.card-titles small {
  display: block;
  margin-top: 2px;
  font: 10px var(--mono);
  color: var(--text-3);
}
.node-count-pill {
  flex: none;
  font: 10px var(--mono);
  color: var(--text-2);
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 2px 7px;
  border-radius: 4px;
}
.card-desc {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}
.card-actions {
  margin-top: auto;
  padding-top: 8px;
}
.card-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 31px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 560;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.card-btn.primary-action {
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.34);
  color: #d6f9ff;
}
.card-btn.primary-action:hover {
  background: linear-gradient(135deg, #4df0ff 0%, #1ec8e8 100%);
  border-color: transparent;
  color: #04131c;
}
</style>
