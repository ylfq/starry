<script setup lang="ts">
/**
 * 案例库单张材质卡片组件。
 * 展示实时 WebGPU 渲染预览舞台、编译骨架屏、动态/编辑状态角标、节点规模与操作按钮。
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
  stats: { nodes: number; edges: number }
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
        <span>{{ failed ? 'SHADER ERROR' : 'COMPILING WGSL…' }}</span>
      </div>
      <div class="frame-mark tl" />
      <div class="frame-mark tr" />
      <div class="frame-mark bl" />
      <div class="frame-mark br" />

      <div class="stage-top">
        <span class="code-badge">{{ item.code }}</span>
        <span v-if="item.animated" class="live-badge">
          <i class="live-pulse" :class="{ paused: !playing }" />
          动态 LIVE
        </span>
        <span v-else class="static-badge">静态材质</span>
        <span v-if="active" class="editing-badge">
          <Icon name="check" :size="10" :stroke="2.5" />
          当前编辑
        </span>
      </div>

      <button
        type="button"
        class="stage-expand"
        title="沉浸预览"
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
        <span class="node-count-pill" :title="`${stats.nodes} 个节点 · ${stats.edges} 条连线`">
          {{ stats.nodes }} 节点
        </span>
      </div>

      <p class="card-desc">{{ item.description }}</p>

      <ul class="tag-list" aria-label="技术标签">
        <li v-for="tag in item.tags" :key="tag">{{ tag }}</li>
      </ul>

      <div class="card-actions">
        <button type="button" class="card-btn ghost" @click="emit('inspect', item.id)">
          <Icon name="eye" :size="14" />
          沉浸预览
        </button>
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
  background: #1a1e20;
  border: 1px solid #2d3335;
  box-shadow: 0 10px 26px #0000003d;
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}
.showcase-card:hover {
  transform: translateY(-2px);
  border-color: color-mix(in srgb, var(--card-tint) 58%, #3c4545);
  box-shadow:
    0 14px 34px #00000059,
    0 0 0 1px color-mix(in srgb, var(--card-tint) 22%, transparent);
}
.showcase-card.active {
  border-color: #82cfa7;
  box-shadow:
    0 12px 28px #0000004d,
    0 0 0 1px #a5ebc330;
}
.card-stage {
  position: relative;
  isolation: isolate;
  aspect-ratio: 4 / 3;
  background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--card-tint) 24%, #111517), #101315 76%);
  overflow: hidden;
  cursor: pointer;
  outline: none;
}
.card-stage:focus-visible {
  box-shadow: inset 0 0 0 2px var(--mint);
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
  font: 9.5px var(--mono);
  letter-spacing: 1.5px;
  color: #dce5e0a6;
  padding: 4px 8px;
  border-radius: 4px;
  background: #10131499;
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
.code-badge,
.live-badge,
.static-badge,
.editing-badge {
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
.editing-badge {
  background: var(--mint);
  color: #11291d;
  font-weight: 700;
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
  background: #101415bd;
  border: 1px solid #ffffff26;
  color: #ecf3ef;
  backdrop-filter: blur(6px);
  opacity: 0.85;
  transition:
    opacity 0.15s ease,
    background-color 0.15s ease;
}
.card-stage:hover .stage-expand,
.stage-expand:focus-visible {
  opacity: 1;
  background: #1b2421e6;
}
.card-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 15px 16px 16px;
  gap: 10px;
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.card-titles h2 {
  font-size: 16px;
  line-height: 1.25;
  font-weight: 660;
  color: #eef2ef;
}
.card-titles small {
  display: block;
  margin-top: 2px;
  font: 10.5px var(--mono);
  color: #8b9690;
}
.node-count-pill {
  flex: none;
  font: 10px var(--mono);
  color: #a6b2ab;
  background: #23282a;
  border: 1px solid #353c3d;
  padding: 2px 7px;
  border-radius: 4px;
}
.card-desc {
  font-size: 12px;
  line-height: 1.6;
  color: #a2aca6;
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
.card-actions {
  margin-top: auto;
  padding-top: 8px;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px;
}
.card-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 560;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.card-btn.ghost {
  background: #222728;
  border: 1px solid #363e3f;
  color: #cbd4ce;
}
.card-btn.ghost:hover {
  background: #2b3233;
  border-color: #4a5556;
  color: #f2f7f3;
}
.card-btn.primary-action {
  background: #21362c;
  border: 1px solid #44745c;
  color: #cef5de;
}
.card-btn.primary-action:hover {
  background: var(--mint);
  border-color: var(--mint);
  color: #10261b;
}
</style>
