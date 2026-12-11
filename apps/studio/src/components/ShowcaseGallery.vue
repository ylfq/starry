<script setup lang="ts">
/**
 * 动态着色器案例库主视图。
 * 协调案例分类筛选、全局平面/球体预览切换、多表面 WebGPU 渲染器与沉浸预览弹窗。
 */

import { computed, inject, onBeforeUnmount, ref } from 'vue'
import { gpuServiceKey, ShowcaseRenderer, type PreviewMode } from '../gpu'
import {
  showcaseCases,
  showcaseCategories,
  showcaseGraph,
  type ShowcaseCase,
  type ShowcaseCategoryId,
  type ShowcaseId,
} from '../showcase'
import { useShowcaseGrid } from '../editor/useShowcaseGrid'
import Icon from './Icon.vue'
import ShowcaseCard from './ShowcaseCard.vue'
import ShowcaseInspectModal from './ShowcaseInspectModal.vue'

defineProps<{
  activePreset: ShowcaseId
}>()

const emit = defineEmits<{
  open: [id: ShowcaseId]
}>()

const gpu = inject(gpuServiceKey)
if (!gpu) throw new Error('缺少 GPUService 上下文')

const renderer = new ShowcaseRenderer(gpu.ctx)
const category = ref<ShowcaseCategoryId>('all')
const galleryMode = ref<PreviewMode>('plane')
const inspectId = ref<ShowcaseId | null>(null)

const { bindCardStage, bindCardCanvas } = useShowcaseGrid(renderer, galleryMode)

// 预计算每个案例的节点与连线规模，避免渲染期间重复构图
const graphStats = new Map<ShowcaseId, { nodes: number; edges: number }>(
  showcaseCases.map(item => {
    const graph = showcaseGraph(item.id)
    return [item.id, { nodes: graph.nodes.length, edges: graph.edges.length }]
  }),
)

const dynamicCount = showcaseCases.filter(item => item.animated).length

const filteredCases = computed(() => {
  if (category.value === 'all') return showcaseCases
  if (category.value === 'dynamic') return showcaseCases.filter(item => item.animated)
  return showcaseCases.filter(item => item.category === category.value)
})

const inspectCase = computed<ShowcaseCase | null>(() =>
  inspectId.value ? (showcaseCases.find(item => item.id === inspectId.value) ?? null) : null,
)

const inspectIndex = computed(() =>
  inspectId.value ? filteredCases.value.findIndex(item => item.id === inspectId.value) : -1,
)

function categoryCount(id: ShowcaseCategoryId): number {
  if (id === 'all') return showcaseCases.length
  if (id === 'dynamic') return dynamicCount
  return showcaseCases.filter(item => item.category === id).length
}

function statsOf(id: ShowcaseId) {
  return graphStats.get(id) ?? { nodes: 0, edges: 0 }
}

function stepInspect(delta: -1 | 1): void {
  const list = filteredCases.value
  if (!list.length || !inspectId.value) return
  const currentIdx = list.findIndex(item => item.id === inspectId.value)
  const nextIdx = ((currentIdx < 0 ? 0 : currentIdx) + delta + list.length) % list.length
  inspectId.value = list[nextIdx]!.id
}

function openInStudio(id: ShowcaseId): void {
  inspectId.value = null
  emit('open', id)
}

onBeforeUnmount(() => renderer.dispose())
</script>

<template>
  <section class="showcase-page" aria-label="动态着色器案例库">
    <div class="showcase-shell">
      <header class="showcase-hero">
        <div class="hero-copy">
          <div class="eyebrow mint">
            <span class="eyebrow-line" />
            SHADER SHOWCASE
          </div>
          <div class="hero-title-row">
            <h1>着色器案例库</h1>
            <span class="hero-metric">
              {{ showcaseCases.length }} 案例
              <i>·</i>
              {{ dynamicCount }} 实时动态
            </span>
          </div>
          <p class="hero-subtitle">
            全部案例均由繁星（Starry）原生程序化节点实时编译为 WebGPU 着色器，可独立沉浸检视，或一键载入设计台自由拆解与再创作。
          </p>
        </div>
        <div class="hero-controls">
          <div class="segmented" aria-label="案例预览几何体">
            <button
              type="button"
              :class="{ active: galleryMode === 'plane' }"
              :aria-pressed="galleryMode === 'plane'"
              @click="galleryMode = 'plane'"
            >
              <Icon name="plane" :size="13" />
              平面
            </button>
            <button
              type="button"
              :class="{ active: galleryMode === 'sphere' }"
              :aria-pressed="galleryMode === 'sphere'"
              @click="galleryMode = 'sphere'"
            >
              <Icon name="sphere" :size="14" />
              3D 球体
            </button>
          </div>
          <button
            type="button"
            class="motion-toggle"
            :class="{ paused: !renderer.playing.value }"
            :aria-pressed="renderer.playing.value"
            @click="renderer.setPlaying(!renderer.playing.value)"
          >
            <Icon :name="renderer.playing.value ? 'pause' : 'play'" :size="13" />
            <span>{{ renderer.playing.value ? '暂停动态' : '播放动态' }}</span>
          </button>
        </div>
      </header>

      <nav class="filter-bar" aria-label="案例分类筛选">
        <button
          v-for="tab in showcaseCategories"
          :key="tab.id"
          type="button"
          class="filter-pill"
          :class="{ active: category === tab.id }"
          :aria-pressed="category === tab.id"
          @click="category = tab.id"
        >
          <Icon v-if="tab.id === 'dynamic'" name="sparkles" :size="13" />
          <span>{{ tab.label }}</span>
          <small>{{ String(categoryCount(tab.id)).padStart(2, '0') }}</small>
        </button>
      </nav>

      <div class="showcase-grid">
        <ShowcaseCard
          v-for="item in filteredCases"
          :key="item.id"
          :item="item"
          :active="item.id === activePreset"
          :ready="renderer.readyIds.value.has(item.id)"
          :failed="renderer.failedIds.value.has(item.id)"
          :playing="renderer.playing.value"
          :stats="statsOf(item.id)"
          :bind-stage="el => bindCardStage(item.id, el)"
          :bind-canvas="el => bindCardCanvas(item.id, el)"
          @inspect="inspectId = $event"
          @open="openInStudio"
        />
      </div>
    </div>

    <ShowcaseInspectModal
      v-if="inspectCase"
      :item="inspectCase"
      :index="inspectIndex"
      :total="filteredCases.length"
      :initial-mode="galleryMode"
      :stats="statsOf(inspectCase.id)"
      :renderer="renderer"
      @close="inspectId = null"
      @step="stepInspect"
      @open="openInStudio"
    />
  </section>
</template>

<style scoped>
.showcase-page {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  background:
    radial-gradient(circle at 12% -8%, #213a3140, transparent 42%),
    radial-gradient(circle at 88% 6%, #2824423b, transparent 40%),
    var(--canvas);
}
.showcase-shell {
  width: min(1440px, 100%);
  margin: 0 auto;
  padding: 28px 30px 44px;
}
.showcase-hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
  padding-bottom: 22px;
  border-bottom: 1px solid #2a3031;
}
.hero-copy {
  max-width: 720px;
}
.hero-copy .eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.hero-title-row {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.hero-title-row h1 {
  font-size: 26px;
  line-height: 1.2;
  letter-spacing: 0.3px;
  font-weight: 680;
  color: #eff3f0;
}
.hero-metric {
  font: 11px var(--mono);
  color: #9bb8a8;
  background: #1e2a24;
  border: 1px solid #32493d;
  padding: 3px 9px;
  border-radius: 999px;
}
.hero-metric i {
  font-style: normal;
  margin: 0 5px;
  color: #5b7567;
}
.hero-subtitle {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.65;
  color: #9ba59f;
}
.hero-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.motion-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 12px;
  border-radius: 5px;
  border: 1px solid #394d42;
  background: #1d2b23;
  color: #c5ebd4;
  font-size: 11.5px;
  font-weight: 550;
}
.motion-toggle:hover {
  background: #263a2f;
  border-color: #4f6d5c;
}
.motion-toggle.paused {
  border-color: #3a4042;
  background: #202426;
  color: #b1bab5;
}
.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 18px 0 22px;
}
.filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid #2e3535;
  background: #1a1e20;
  color: #a5b0aa;
  font-size: 12px;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease;
}
.filter-pill small {
  font: 10px var(--mono);
  color: #79857e;
}
.filter-pill:hover {
  border-color: #45514b;
  color: #e4ece6;
}
.filter-pill.active {
  border-color: #6ab994;
  background: #20332a;
  color: #ddf8e8;
}
.filter-pill.active small {
  color: var(--mint);
}
.showcase-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(308px, 1fr));
  gap: 20px;
}
@media (max-width: 900px) {
  .showcase-shell {
    padding: 20px 18px 34px;
  }
}
@media (max-width: 600px) {
  .showcase-shell {
    padding: 16px 14px 28px;
  }
  .hero-title-row h1 {
    font-size: 21px;
  }
  .showcase-grid {
    grid-template-columns: 1fr;
    gap: 14px;
  }
}
</style>
