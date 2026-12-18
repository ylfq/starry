<script setup lang="ts">
/**
 * 左侧节点库侧边栏组件。
 *
 * 职责划分：
 * - 数据检索与泛型签名索引交由 `editor/NodeSearchIndex.ts` 纯逻辑模块维护；
 * - 本组件专注呈现五域筛选导航、全文搜索、最近使用快捷区与可折叠分类列表（单列/双列自适应），
 *   点击或拖拽即可将全量 167 个着色器节点直接添加至画布。
 */

import { computed, nextTick, ref } from 'vue'
import {
  NODE_CATEGORIES,
  NODE_DOMAINS,
  definitionOf,
  nodeKinds,
  nodeLabel,
  type Kind,
  type NodeDomainId,
} from '../graph'
import { endNodeDrag, startNodeDrag } from '../editor/NodeDragTransfer'
import { buildNodeLibraryTooltip, filterNodeCategories } from '../editor/NodeSearchIndex'
import Icon from './Icon.vue'

const emit = defineEmits<{ add: [kind: Kind, signature?: string] }>()

const searchBox = ref<HTMLInputElement>()
const listEl = ref<HTMLElement>()

const query = ref('')
const activeDomain = ref<'all' | NodeDomainId>('all')
const recentKinds = ref<Kind[]>([])

// 「全部」视图下默认折叠低频底层运算组；切入单领域视图时展开该领域核心组
const defaultAllFoldedIds = NODE_CATEGORIES.filter(cat => cat.defaultFoldedInAll).map(cat => cat.id)
const defaultMathTabFoldedIds = ['math-round', 'math-logic', 'math-cast', 'math-bitwise', 'math-pack']

const foldedByScope = ref<Record<string, Set<string>>>({
  all: new Set(defaultAllFoldedIds),
  io: new Set(),
  space: new Set(),
  math: new Set(defaultMathTabFoldedIds),
  surface: new Set(),
  shader: new Set(),
})

const term = computed(() => query.value.trim().toLowerCase())

const allMatchingCategories = computed(() => filterNodeCategories(query.value))

const globalMatchCount = computed(() =>
  allMatchingCategories.value.reduce((acc, cat) => acc + cat.kinds.length, 0),
)

const visibleCategories = computed(() => {
  if (activeDomain.value === 'all') return allMatchingCategories.value
  return allMatchingCategories.value.filter(cat => cat.domain === activeDomain.value)
})

const visibleNodeCount = computed(() =>
  visibleCategories.value.reduce((acc, cat) => acc + cat.kinds.length, 0),
)

const activeFoldSet = computed(() => foldedByScope.value[activeDomain.value] ?? foldedByScope.value.all!)

function isFolded(catId: string): boolean {
  if (term.value) return false
  return activeFoldSet.value.has(catId)
}

function toggleCategory(catId: string): void {
  if (term.value) return
  const scope = activeDomain.value
  const next = new Set(foldedByScope.value[scope])
  if (next.has(catId)) next.delete(catId)
  else next.add(catId)
  foldedByScope.value = { ...foldedByScope.value, [scope]: next }
}

const allVisibleFolded = computed(() => {
  if (term.value || visibleCategories.value.length === 0) return false
  const set = activeFoldSet.value
  return visibleCategories.value.every(cat => set.has(cat.id))
})

function toggleAllVisible(): void {
  if (term.value || visibleCategories.value.length === 0) return
  const scope = activeDomain.value
  const next = new Set(foldedByScope.value[scope])
  if (allVisibleFolded.value) {
    for (const cat of visibleCategories.value) next.delete(cat.id)
  } else {
    for (const cat of visibleCategories.value) next.add(cat.id)
  }
  foldedByScope.value = { ...foldedByScope.value, [scope]: next }
}

function selectDomain(domain: 'all' | NodeDomainId): void {
  if (activeDomain.value === domain) return
  activeDomain.value = domain
  if (listEl.value) listEl.value.scrollTop = 0
}

function recordRecent(kind: Kind): void {
  recentKinds.value = [kind, ...recentKinds.value.filter(k => k !== kind)].slice(0, 4)
}

function handleAdd(kind: Kind): void {
  recordRecent(kind)
  emit('add', kind)
}

function handleDragStart(event: DragEvent, kind: Kind): void {
  // 避免在 dragstart 同帧修改「最近使用」列表触发侧栏 DOM 重排与拖拽快照卡顿，改为投放成功后记录
  startNodeDrag(event, kind)
}

function handleSearchEnter(): void {
  const firstKind = visibleCategories.value[0]?.kinds[0]
  if (firstKind) {
    handleAdd(firstKind)
  } else if (activeDomain.value !== 'all' && allMatchingCategories.value[0]?.kinds[0]) {
    activeDomain.value = 'all'
    handleAdd(allMatchingCategories.value[0].kinds[0])
  }
}

/** 聚焦并全选节点搜索框（供 `/`、`A` 快捷键与画布空白双击触发）。 */
async function focusSearch(): Promise<void> {
  await nextTick()
  searchBox.value?.focus()
  searchBox.value?.select()
}

function clearSearch(): void {
  query.value = ''
  searchBox.value?.blur()
}

defineExpose({ focusSearch, recordRecent })
</script>

<template>
  <aside class="library-panel" aria-label="节点库侧边栏">
    <header class="library-header">
      <div class="library-brand-row">
        <div class="library-title-cluster">
          <h2>节点库</h2>
          <span
            v-tip="{ text: `当前显示 ${visibleNodeCount} / 共 ${nodeKinds.length} 个节点`, placement: 'bottom' }"
            class="count-tag"
          >
            {{
              visibleNodeCount === nodeKinds.length
                ? nodeKinds.length
                : `${visibleNodeCount}/${nodeKinds.length}`
            }}
          </span>
        </div>

        <button
          v-tip="{ text: allVisibleFolded ? '展开当前全部分类' : '折叠当前全部分类', placement: 'bottom' }"
          type="button"
          class="icon-button fold-all-btn"
          :disabled="!!term"
          :aria-label="allVisibleFolded ? '展开当前全部分类' : '折叠当前全部分类'"
          @click="toggleAllVisible"
        >
          <Icon name="fold" :size="13" />
        </button>
      </div>

      <label class="search-field">
        <Icon name="search" :size="13.5" />
        <input
          ref="searchBox"
          v-model="query"
          placeholder="搜索节点、符号或 WGSL 函数…"
          aria-label="搜索节点"
          @keydown.esc="clearSearch"
          @keydown.enter.prevent="handleSearchEnter"
        />
        <kbd v-if="!query" v-tip="{ text: '快速检索节点', shortcut: '/', placement: 'bottom' }">/</kbd>
        <button v-else v-tip="'清空搜索'" type="button" @click.prevent="query = ''">
          <Icon name="close" :size="12" />
        </button>
      </label>

      <nav class="domain-rail" aria-label="节点领域筛选">
        <button
          v-tip="{ text: '浏览全部五大领域节点', placement: 'bottom' }"
          type="button"
          class="domain-tab"
          :class="{ active: activeDomain === 'all' }"
          style="--dom-accent: #38e8ff"
          @click="selectDomain('all')"
        >
          全部
        </button>
        <button
          v-for="dom in NODE_DOMAINS"
          :key="dom.id"
          v-tip="{ text: dom.label, accent: dom.accent, placement: 'bottom' }"
          type="button"
          class="domain-tab"
          :class="{ active: activeDomain === dom.id }"
          :style="{ '--dom-accent': dom.accent }"
          @click="selectDomain(dom.id)"
        >
          {{ dom.shortLabel }}
        </button>
      </nav>
    </header>

    <div ref="listEl" class="node-list">
      <section
        v-if="!term && activeDomain === 'all' && recentKinds.length > 0"
        class="recent-section"
        aria-label="最近使用节点"
      >
        <div class="recent-head">
          <span>最近使用</span>
          <button v-tip="'清空最近记录'" type="button" @click="recentKinds = []">清空</button>
        </div>
        <div class="group-items is-grid">
          <button
            v-for="kind in recentKinds"
            :key="'recent-' + kind"
            v-tip="buildNodeLibraryTooltip(kind)"
            type="button"
            class="library-item is-compact"
            :style="{ '--node-color': definitionOf(kind).color }"
            draggable="true"
            @dragstart="handleDragStart($event, kind)"
            @dragend="endNodeDrag"
            @click="handleAdd(kind)"
          >
            <span class="kind-icon">
              <Icon :name="definitionOf(kind).icon ?? kind" :size="11.5" />
            </span>
            <span class="item-label">{{ nodeLabel({ kind }) }}</span>
          </button>
        </div>
      </section>

      <section
        v-for="cat in visibleCategories"
        :key="cat.id"
        class="library-group"
        :style="{ '--group-accent': cat.accent }"
      >
        <button
          type="button"
          class="group-head"
          :aria-expanded="!isFolded(cat.id)"
          @click="toggleCategory(cat.id)"
        >
          <Icon
            class="group-caret"
            :class="{ fold: isFolded(cat.id) }"
            name="chevron"
            :size="11"
          />
          <span class="group-title">{{ cat.name }}</span>
          <small class="group-count">{{ cat.kinds.length }}</small>
        </button>

        <div
          v-if="!isFolded(cat.id)"
          class="group-items"
          :class="{ 'is-grid': cat.layout === 'grid' }"
        >
          <button
            v-for="kind in cat.kinds"
            :key="kind"
            v-tip="buildNodeLibraryTooltip(kind)"
            type="button"
            class="library-item"
            :class="{ 'is-compact': cat.layout === 'grid' }"
            :style="{ '--node-color': definitionOf(kind).color }"
            draggable="true"
            @dragstart="handleDragStart($event, kind)"
            @dragend="endNodeDrag"
            @click="handleAdd(kind)"
          >
            <span class="kind-icon">
              <Icon :name="definitionOf(kind).icon ?? kind" :size="cat.layout === 'grid' ? 11.5 : 13.5" />
            </span>
            <span class="item-label">{{ nodeLabel({ kind }) }}</span>
            <Icon v-if="cat.layout === 'list'" class="item-add" name="plus" :size="11.5" />
          </button>
        </div>
      </section>

      <div v-if="!visibleCategories.length" class="empty-state">
        <p>当前筛选下没有匹配的节点</p>
        <button
          v-if="activeDomain !== 'all' && globalMatchCount > 0"
          type="button"
          class="empty-switch-btn"
          @click="selectDomain('all')"
        >
          查看全部领域中的 {{ globalMatchCount }} 个匹配项
        </button>
        <button
          v-else-if="query"
          type="button"
          class="empty-switch-btn"
          @click="query = ''"
        >
          清空搜索条件
        </button>
      </div>
    </div>
  </aside>
</template>
