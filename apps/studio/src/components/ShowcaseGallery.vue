<script lang="ts">
import { showcaseCases, showcaseDocument, type ShowcaseId } from '../showcase'

interface ShowcaseGraphStats {
  readonly nodes: number
  readonly edges: number
  readonly aggregates: number
  readonly hasMrt: boolean
}

let cachedGraphStats: Map<ShowcaseId, ShowcaseGraphStats> | null = null

function getShowcaseGraphStats(): Map<ShowcaseId, ShowcaseGraphStats> {
  if (!cachedGraphStats) {
    cachedGraphStats = new Map(
      showcaseCases.map(item => {
        const payload = showcaseDocument(item.id)
        const aggs = payload.aggregates ?? []
        const innerNodes = aggs.reduce((acc, agg) => acc + agg.graph.nodes.length, 0)
        const innerEdges = aggs.reduce((acc, agg) => acc + agg.graph.edges.length, 0)
        const hasMrt = payload.graph.nodes.some(n => n.kind === 'mrtOutput')
        return [
          item.id,
          {
            nodes: payload.graph.nodes.length + innerNodes,
            edges: payload.graph.edges.length + innerEdges,
            aggregates: aggs.length,
            hasMrt,
          },
        ]
      }),
    )
  }
  return cachedGraphStats
}
</script>

<script setup lang="ts">
/**
 * 繁星（Starry）着色器案例库主视图。
 * 采用画廊式高分辨率视觉编排与吸顶检索筛选栏：静态案例单帧超采样定格，
 * 动态案例仅在鼠标悬停时实时渲染，支持按分类与关键词即时过滤、配置全局或单卡封面渲染几何体，
 * 并将单卡自定义封面几何持久化至本地存储。
 */

import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { gpuServiceKey, ShowcaseRenderer, type PreviewMode } from '../gpu'
import {
  isShowcaseId,
  showcaseCategories,
  showcaseInfo,
  type ShowcaseCase,
  type ShowcaseCategoryId,
} from '../showcase'
import { PBR_SHAPE_CHOICES } from '../editor/PreviewShapes'
import { useShowcaseGrid } from '../editor/useShowcaseGrid'
import Icon from './Icon.vue'
import ShowcaseCard from './ShowcaseCard.vue'
import ShowcaseInspectModal from './ShowcaseInspectModal.vue'

defineProps<{
  activePreset?: ShowcaseId | undefined
}>()

const emit = defineEmits<{
  open: [id: ShowcaseId]
}>()

const gpu = inject(gpuServiceKey)
if (!gpu) throw new Error('缺少 GPUService 上下文')

const COVER_MODES_STORAGE_KEY = 'starry.showcase.coverModes.v1'
const coverShapeChoices = PBR_SHAPE_CHOICES
const validPreviewModes = new Set<PreviewMode>(coverShapeChoices.map(shape => shape.id))

function isValidPreviewMode(value: unknown): value is PreviewMode {
  return typeof value === 'string' && validPreviewModes.has(value as PreviewMode)
}

function loadSavedCoverModes(): Partial<Record<ShowcaseId, PreviewMode>> {
  try {
    const raw = localStorage.getItem(COVER_MODES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Partial<Record<ShowcaseId, PreviewMode>> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (isShowcaseId(key) && isValidPreviewMode(value)) {
        result[key] = value
      }
    }
    return result
  } catch {
    return {}
  }
}

function persistCoverModes(map: Partial<Record<ShowcaseId, PreviewMode>>): void {
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(COVER_MODES_STORAGE_KEY)
    } else {
      localStorage.setItem(COVER_MODES_STORAGE_KEY, JSON.stringify(map))
    }
  } catch {
    /* 无痕或受限存储环境下安全忽略 */
  }
}

const renderer = new ShowcaseRenderer(gpu.ctx)
const category = ref<ShowcaseCategoryId>('all')
const searchQuery = ref('')
const searchInput = ref<HTMLInputElement>()
const globalCoverMode = ref<'default' | PreviewMode>('default')
const customCoverModes = ref<Partial<Record<ShowcaseId, PreviewMode>>>(loadSavedCoverModes())
const sessionCoverOverrides = ref<Partial<Record<ShowcaseId, PreviewMode>>>({})
const inspectId = ref<ShowcaseId | null>(null)

const hasCustomCoverModes = computed(() => Object.keys(customCoverModes.value).length > 0)

/** 计算全部案例当前生效的封面渲染几何体映射。 */
const resolvedCardModes = computed<Readonly<Record<ShowcaseId, PreviewMode>>>(() => {
  const result = {} as Record<ShowcaseId, PreviewMode>
  const globalMode = globalCoverMode.value
  for (const item of showcaseCases) {
    result[item.id] =
      globalMode === 'default'
        ? (customCoverModes.value[item.id] ?? item.coverMode)
        : (sessionCoverOverrides.value[item.id] ?? globalMode)
  }
  return result
})

const { stageBinder, canvasBinder, hoveredCardId, setCardHovered, clearCardHover } = useShowcaseGrid(
  renderer,
  resolvedCardModes,
)

const graphStats = getShowcaseGraphStats()

const dynamicCount = showcaseCases.filter(item => item.animated).length
const pbrCount = showcaseCases.filter(item => item.category === 'pbr').length

const filteredCases = computed(() => {
  let list = showcaseCases
  if (category.value === 'dynamic') {
    list = list.filter(item => item.animated)
  } else if (category.value !== 'all') {
    list = list.filter(item => item.category === category.value)
  }
  const keyword = searchQuery.value.trim().toLowerCase()
  if (!keyword) return list
  return list.filter(
    item =>
      item.title.toLowerCase().includes(keyword) ||
      item.en.toLowerCase().includes(keyword) ||
      item.code.toLowerCase().includes(keyword) ||
      item.description.toLowerCase().includes(keyword) ||
      item.tags.some(tag => tag.toLowerCase().includes(keyword)),
  )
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
  return graphStats.get(id) ?? { nodes: 0, edges: 0, aggregates: 0, hasMrt: false }
}

function selectGlobalCoverMode(next: 'default' | PreviewMode): void {
  globalCoverMode.value = next
  sessionCoverOverrides.value = {}
}

function selectCardCoverMode(id: ShowcaseId, next: PreviewMode): void {
  if (globalCoverMode.value === 'default') {
    const nextMap: Partial<Record<ShowcaseId, PreviewMode>> = { ...customCoverModes.value }
    if (next === showcaseInfo(id).coverMode) {
      delete nextMap[id]
    } else {
      nextMap[id] = next
    }
    customCoverModes.value = nextMap
    persistCoverModes(nextMap)
    return
  }
  sessionCoverOverrides.value = { ...sessionCoverOverrides.value, [id]: next }
}

function resetCustomCoverModes(): void {
  globalCoverMode.value = 'default'
  customCoverModes.value = {}
  sessionCoverOverrides.value = {}
  persistCoverModes({})
}

function openInspect(id: ShowcaseId): void {
  clearCardHover()
  inspectId.value = id
}

function stepInspect(delta: -1 | 1): void {
  const list = filteredCases.value
  if (!list.length || !inspectId.value) return
  const currentIdx = list.findIndex(item => item.id === inspectId.value)
  const nextIdx = ((currentIdx < 0 ? 0 : currentIdx) + delta + list.length) % list.length
  inspectId.value = list[nextIdx]!.id
}

function openInStudio(id: ShowcaseId): void {
  clearCardHover()
  inspectId.value = null
  emit('open', id)
}

function resetFilters(): void {
  category.value = 'all'
  searchQuery.value = ''
}

function onGalleryKeydown(event: KeyboardEvent): void {
  if (inspectId.value) return
  if (
    event.key === '/' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
  ) {
    event.preventDefault()
    searchInput.value?.focus()
  }
}

watch([category, searchQuery], () => {
  clearCardHover()
})

onMounted(() => {
  window.addEventListener('keydown', onGalleryKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGalleryKeydown)
  renderer.dispose()
})
</script>

<template>
  <section class="showcase-page" aria-label="动态着色器案例库">
    <div class="showcase-backdrop-grid" aria-hidden="true" />

    <div class="showcase-shell">
      <header class="showcase-masthead">
        <div class="masthead-copy">
          <div class="masthead-eyebrow">
            <i class="eyebrow-dot" aria-hidden="true" />
            <span>STARRY · WEBGPU SHADER ARCHIVE</span>
          </div>
          <h1>着色器案例库</h1>
          <p class="masthead-subtitle">
            由繁星节点图与自定义聚合节点实时编译为 WebGPU 着色器；悬停卡片即可实时预览动态与 3D 旋转，并自由定制封面几何。
          </p>
        </div>

        <dl class="masthead-stats" aria-label="案例库概览">
          <div class="stat-cell">
            <dt>精选案例</dt>
            <dd>{{ String(showcaseCases.length).padStart(2, '0') }}</dd>
          </div>
          <div class="stat-cell">
            <dt>动态特效</dt>
            <dd class="is-ok">{{ String(dynamicCount).padStart(2, '0') }}</dd>
          </div>
          <div class="stat-cell">
            <dt>PBR 材质</dt>
            <dd class="is-accent">{{ String(pbrCount).padStart(2, '0') }}</dd>
          </div>
        </dl>
      </header>
    </div>

    <div class="gallery-toolbar-wrap">
      <div class="gallery-toolbar">
        <nav class="filter-rail" aria-label="案例分类筛选">
          <button
            v-for="tab in showcaseCategories"
            :key="tab.id"
            type="button"
            class="filter-tab"
            :class="{ active: category === tab.id }"
            :aria-pressed="category === tab.id"
            @click="category = tab.id"
          >
            <Icon v-if="tab.id === 'dynamic'" name="sparkles" :size="12" />
            <span>{{ tab.label }}</span>
            <small>{{ String(categoryCount(tab.id)).padStart(2, '0') }}</small>
          </button>
        </nav>

        <div class="toolbar-utilities">
          <label class="search-field">
            <Icon name="search" :size="13" />
            <input
              ref="searchInput"
              v-model="searchQuery"
              type="search"
              placeholder="搜索案例、标签或编号…"
              aria-label="搜索案例"
              @keydown.escape="searchQuery = ''"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="search-clear"
              aria-label="清空搜索"
              @click="searchQuery = ''"
            >
              <Icon name="close" :size="11" />
            </button>
            <kbd v-else class="search-kbd">/</kbd>
          </label>

          <div class="cover-mode-bar" aria-label="封面渲染几何">
            <div class="segmented">
              <button
                v-tip="'按各案例默认配置（含单卡自定义）展示封面几何'"
                type="button"
                :class="{ active: globalCoverMode === 'default' }"
                :aria-pressed="globalCoverMode === 'default'"
                @click="selectGlobalCoverMode('default')"
              >
                默认
              </button>
              <button
                v-for="shape in coverShapeChoices"
                :key="shape.id"
                v-tip="`全部封面统一切换为${shape.title}`"
                type="button"
                :class="{ active: globalCoverMode === shape.id }"
                :aria-pressed="globalCoverMode === shape.id"
                @click="selectGlobalCoverMode(shape.id)"
              >
                <Icon :name="shape.icon" :size="13" />
                <span>{{ shape.shortLabel }}</span>
              </button>
            </div>
            <button
              v-if="hasCustomCoverModes && globalCoverMode === 'default'"
              v-tip="'重置所有单卡自定义封面几何为默认配置'"
              type="button"
              class="cover-reset-btn"
              aria-label="重置封面几何"
              @click="resetCustomCoverModes"
            >
              <Icon name="reset" :size="12" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="showcase-shell showcase-content">
      <div v-if="searchQuery.trim()" class="result-summary">
        <span>匹配到 <strong>{{ filteredCases.length }}</strong> / {{ showcaseCases.length }} 个案例</span>
        <button type="button" class="reset-link" @click="resetFilters">重置筛选</button>
      </div>

      <div v-if="filteredCases.length > 0" class="showcase-grid">
        <ShowcaseCard
          v-for="item in filteredCases"
          :key="item.id"
          :item="item"
          :cover-mode="resolvedCardModes[item.id]"
          :active="item.id === activePreset"
          :ready="renderer.readyIds.value.has(item.id)"
          :failed="renderer.failedIds.value.has(item.id)"
          :hovered="hoveredCardId === item.id"
          :stats="statsOf(item.id)"
          :bind-stage="stageBinder(item.id)"
          :bind-canvas="canvasBinder(item.id)"
          @inspect="openInspect"
          @open="openInStudio"
          @hover="setCardHovered"
          @update:cover-mode="selectCardCoverMode"
        />
      </div>

      <div v-else class="showcase-empty">
        <Icon name="search" :size="24" />
        <h3>未找到匹配的着色器案例</h3>
        <p>尝试切换分类页签或使用其他关键词（如「PBR」「Voronoi」「自定义节点」）。</p>
        <button type="button" class="empty-reset-btn" @click="resetFilters">查看全部案例</button>
      </div>
    </div>

    <ShowcaseInspectModal
      v-if="inspectCase"
      :item="inspectCase"
      :index="inspectIndex"
      :total="filteredCases.length"
      :initial-mode="resolvedCardModes[inspectCase.id]"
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
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  background:
    radial-gradient(ellipse 68% 36% at 14% 0%, rgba(56, 232, 255, 0.09), transparent 64%),
    radial-gradient(ellipse 56% 32% at 86% 2%, rgba(129, 140, 248, 0.09), transparent 60%),
    #070a10;
}

.showcase-backdrop-grid {
  position: absolute;
  inset: 0 0 auto 0;
  height: 360px;
  pointer-events: none;
  background-image: radial-gradient(rgba(148, 174, 214, 0.14) 1px, transparent 1px);
  background-size: 26px 26px;
  mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.55) 0%, transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.55) 0%, transparent 100%);
}

.showcase-shell {
  position: relative;
  width: min(1560px, 100%);
  margin: 0 auto;
  padding: 28px 32px 0;
}

.showcase-content {
  padding-top: 22px;
  padding-bottom: 52px;
}

.showcase-masthead {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
  padding-bottom: 22px;
}

.masthead-copy {
  max-width: 780px;
}

.masthead-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 600 10px/1 var(--mono);
  letter-spacing: 0.16em;
  color: var(--accent);
  margin-bottom: 10px;
}

.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 10px rgba(56, 232, 255, 0.7);
}

.masthead-copy h1 {
  font-size: 28px;
  line-height: 1.16;
  letter-spacing: 0.015em;
  font-weight: 700;
  color: #f4f8ff;
}

.masthead-subtitle {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-2);
}

.masthead-stats {
  display: flex;
  align-items: stretch;
  margin: 0;
  border-radius: 10px;
  background: rgba(13, 19, 31, 0.86);
  border: 1px solid rgba(148, 174, 214, 0.14);
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}

.stat-cell {
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-start;
  gap: 3px;
  padding: 10px 18px;
  min-width: 96px;
}

.stat-cell + .stat-cell {
  border-left: 1px solid rgba(148, 174, 214, 0.11);
}

.stat-cell dt {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.stat-cell dd {
  margin: 0;
  font: 650 20px/1.1 var(--mono);
  font-variant-numeric: tabular-nums;
  color: #eef5ff;
}

.stat-cell dd.is-ok {
  color: #6df2be;
}

.stat-cell dd.is-accent {
  color: #6ceeff;
}

.gallery-toolbar-wrap {
  position: sticky;
  top: 0;
  z-index: 8;
  background: rgba(8, 11, 17, 0.96);
  border-top: 1px solid rgba(148, 174, 214, 0.1);
  border-bottom: 1px solid rgba(148, 174, 214, 0.13);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.34);
}

.gallery-toolbar {
  width: min(1560px, 100%);
  margin: 0 auto;
  padding: 11px 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.filter-rail {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 520;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.filter-tab small {
  font: 10px/1 var(--mono);
  color: var(--text-3);
  padding: 2px 5px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.08);
}

.filter-tab:hover {
  background: rgba(148, 174, 214, 0.07);
  color: var(--text-1);
}

.filter-tab.active {
  border-color: var(--accent-border);
  background: var(--accent-bg-strong);
  color: #ecfcff;
}

.filter-tab.active svg {
  color: var(--accent);
}

.filter-tab.active small {
  background: rgba(6, 18, 28, 0.6);
  color: var(--accent);
}

.toolbar-utilities {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.search-field {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  width: 212px;
  padding: 0 9px;
  border-radius: 7px;
  background: #0c121e;
  border: 1px solid rgba(148, 174, 214, 0.16);
  color: var(--text-3);
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.search-field:focus-within {
  border-color: var(--accent-border);
  background: #0f1726;
  color: var(--accent);
}

.search-field input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font-size: 12px;
}

.search-field input::placeholder {
  color: var(--text-3);
}

.search-field input::-webkit-search-cancel-button {
  -webkit-appearance: none;
}

.search-clear {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  color: var(--text-2);
}

.search-clear:hover {
  background: rgba(148, 174, 214, 0.14);
  color: var(--text-1);
}

.search-kbd {
  font: 10px/1 var(--mono);
  color: var(--text-3);
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  background: rgba(148, 174, 214, 0.06);
}

.cover-mode-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cover-mode-bar .segmented button {
  height: 24px;
  padding: 0 7px;
  gap: 4px;
  font-size: 11px;
  white-space: nowrap;
}

.cover-reset-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: #0c121e;
  border: 1px solid rgba(148, 174, 214, 0.18);
  color: var(--text-2);
  transition:
    border-color 0.15s ease,
    color 0.15s ease,
    background-color 0.15s ease;
}

.cover-reset-btn:hover {
  background: var(--raised);
  border-color: var(--accent-border);
  color: var(--accent);
}

.result-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 16px;
  font-size: 12px;
  color: var(--text-2);
}

.result-summary strong {
  font-family: var(--mono);
  color: var(--accent-strong);
}

.reset-link {
  font-size: 12px;
  color: var(--accent);
  padding: 2px 6px;
  border-radius: 4px;
}

.reset-link:hover {
  background: var(--accent-bg);
}

.showcase-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(308px, 1fr));
  gap: 18px;
}

.showcase-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 64px 24px;
  border-radius: 14px;
  border: 1px dashed rgba(148, 174, 214, 0.2);
  background: rgba(12, 17, 27, 0.56);
  color: var(--text-3);
  gap: 10px;
}

.showcase-empty h3 {
  font-size: 15px;
  font-weight: 620;
  color: var(--text-1);
}

.showcase-empty p {
  font-size: 12.5px;
  color: var(--text-2);
}

.empty-reset-btn {
  margin-top: 6px;
  height: 32px;
  padding: 0 14px;
  border-radius: 7px;
  border: 1px solid var(--accent-border);
  background: var(--accent-bg);
  color: #e4fbff;
  font-size: 12px;
  font-weight: 560;
}

.empty-reset-btn:hover {
  background: var(--accent-bg-strong);
}

@media (max-width: 960px) {
  .showcase-shell {
    padding: 22px 20px 0;
  }
  .showcase-content {
    padding-top: 18px;
    padding-bottom: 38px;
  }
  .gallery-toolbar {
    padding: 10px 20px;
  }
  .showcase-grid {
    grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
    gap: 16px;
  }
}

@media (max-width: 640px) {
  .showcase-shell {
    padding: 18px 14px 0;
  }
  .showcase-content {
    padding-top: 16px;
    padding-bottom: 32px;
  }
  .masthead-copy h1 {
    font-size: 22px;
  }
  .masthead-stats {
    width: 100%;
  }
  .stat-cell {
    flex: 1;
    min-width: 0;
    padding: 9px 12px;
  }
  .gallery-toolbar {
    padding: 10px 14px;
  }
  .toolbar-utilities {
    width: 100%;
  }
  .search-field {
    flex: 1;
    width: auto;
  }
  .cover-mode-bar {
    width: 100%;
    overflow-x: auto;
  }
  .showcase-grid {
    grid-template-columns: 1fr;
    gap: 14px;
  }
}
</style>
