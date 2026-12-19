<script setup lang="ts">
/**
 * 左侧节点库侧边栏组件。
 *
 * 职责划分：
 * - 数据检索与泛型签名索引交由 `editor/NodeSearchIndex.ts` 纯逻辑模块维护；
 * - 根据当前编辑模式（着色器编辑 / 自定义聚合纯运算子图）严格过滤允许添加的节点，
 *   并在聚合模式下隐藏一切绑定着色器外部依赖的节点与分类，同时提供自定义聚合节点的快速新建、拖放添加与一键进入编辑。
 */

import { computed, nextTick, ref, watch } from 'vue'
import {
  NODE_CATEGORIES,
  NODE_DOMAINS,
  aggregateIdFromKind,
  definitionOf,
  isAggregateKind,
  isKind,
  nodeLabel,
  type AggregateNodeDef,
  type Kind,
  type NodeDomainId,
} from '../graph'
import { endNodeDrag, startNodeDrag } from '../editor/NodeDragTransfer'
import { buildNodeLibraryTooltip, filterNodeCategoriesForMode } from '../editor/NodeSearchIndex'
import Icon from './Icon.vue'

const props = defineProps<{
  mode: 'shader' | 'aggregate'
  docAggregates: readonly AggregateNodeDef[]
  libraryAggregates: readonly AggregateNodeDef[]
  activeAggregateId: string | null
  registryTick: number
}>()

const emit = defineEmits<{
  add: [kind: Kind, signature?: string]
  'create-aggregate': []
  'edit-aggregate': [id: string]
}>()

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
  aggregate: new Set(),
})

const term = computed(() => query.value.trim().toLowerCase())

const allModeCategories = computed(() => {
  void props.registryTick
  return filterNodeCategoriesForMode('', props.mode, {
    docAggregates: props.docAggregates,
    libraryAggregates: props.libraryAggregates,
    activeAggregateId: props.activeAggregateId,
  })
})

const modeTotalNodeCount = computed(() =>
  allModeCategories.value.reduce((acc, cat) => acc + cat.kinds.length, 0),
)

const modeAllowedKinds = computed(() => {
  const set = new Set<Kind>()
  for (const cat of allModeCategories.value) {
    for (const k of cat.kinds) set.add(k)
  }
  return set
})

const availableDomains = computed(() => {
  const nonEmptyDomains = new Set(allModeCategories.value.map(cat => cat.domain))
  // 着色器与聚合模式下始终保留「聚合」页签，便于快速新建自定义聚合节点
  nonEmptyDomains.add('aggregate')
  return NODE_DOMAINS.filter(dom => nonEmptyDomains.has(dom.id))
})

watch(
  () => [props.mode, availableDomains.value] as const,
  () => {
    if (activeDomain.value !== 'all' && !availableDomains.value.some(d => d.id === activeDomain.value)) {
      activeDomain.value = 'all'
    }
  },
)

const allMatchingCategories = computed(() => {
  void props.registryTick
  return filterNodeCategoriesForMode(query.value, props.mode, {
    docAggregates: props.docAggregates,
    libraryAggregates: props.libraryAggregates,
    activeAggregateId: props.activeAggregateId,
  })
})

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

const visibleRecentKinds = computed(() =>
  recentKinds.value.filter(kind => modeAllowedKinds.value.has(kind) && isKind(kind)),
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
            v-tip="{ text: `当前可用 ${visibleNodeCount} / 共 ${modeTotalNodeCount} 个节点`, placement: 'bottom' }"
            class="count-tag"
          >
            {{
              visibleNodeCount === modeTotalNodeCount
                ? modeTotalNodeCount
                : `${visibleNodeCount}/${modeTotalNodeCount}`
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

      <div v-if="mode === 'aggregate'" class="pure-mode-banner">
        <Icon name="aggregate" :size="12" />
        <span>纯运算模式 · 仅允许无外部依赖运算节点</span>
      </div>

      <label class="search-field">
        <Icon name="search" :size="13.5" />
        <input
          ref="searchBox"
          v-model="query"
          :placeholder="mode === 'aggregate' ? '搜索纯运算或自定义节点…' : '搜索节点、符号或 WGSL 函数…'"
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
          v-tip="{ text: '浏览当前模式全部可用节点', placement: 'bottom' }"
          type="button"
          class="domain-tab"
          :class="{ active: activeDomain === 'all' }"
          style="--dom-accent: #38e8ff"
          @click="selectDomain('all')"
        >
          全部
        </button>
        <button
          v-for="dom in availableDomains"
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
      <button
        v-if="!term && (activeDomain === 'aggregate' || activeDomain === 'all')"
        type="button"
        class="create-agg-quick-btn"
        @click="emit('create-aggregate')"
      >
        <Icon name="plus" :size="12.5" />
        <span>新建自定义节点</span>
      </button>

      <section
        v-if="!term && activeDomain === 'all' && visibleRecentKinds.length > 0"
        class="recent-section"
        aria-label="最近使用节点"
      >
        <div class="recent-head">
          <span>最近使用</span>
          <button v-tip="'清空最近记录'" type="button" @click="recentKinds = []">清空</button>
        </div>
        <div class="group-items is-grid">
          <button
            v-for="kind in visibleRecentKinds"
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
          <div
            v-for="kind in cat.kinds"
            :key="kind"
            class="library-item-wrap"
            :class="{ 'has-edit': isAggregateKind(kind) }"
          >
            <button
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
              <Icon v-if="cat.layout === 'list' && !isAggregateKind(kind)" class="item-add" name="plus" :size="11.5" />
            </button>
            <button
              v-if="isAggregateKind(kind)"
              v-tip="'进入编辑该自定义节点内部子图'"
              type="button"
              class="agg-lib-edit-btn"
              :aria-label="'编辑 ' + nodeLabel({ kind })"
              @click.stop="emit('edit-aggregate', aggregateIdFromKind(kind))"
            >
              <Icon name="edit" :size="11.5" />
            </button>
          </div>
        </div>
      </section>

      <div v-if="!visibleCategories.length" class="empty-state">
        <p>
          {{
            activeDomain === 'aggregate' && !query
              ? '尚无可用的自定义节点'
              : '当前筛选下没有匹配的节点'
          }}
        </p>
        <button
          v-if="activeDomain === 'aggregate' && !query"
          type="button"
          class="empty-switch-btn"
          @click="emit('create-aggregate')"
        >
          立即新建自定义节点
        </button>
        <button
          v-else-if="activeDomain !== 'all' && globalMatchCount > 0"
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

<style scoped>
.pure-mode-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 5px;
  background: rgba(56, 189, 248, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.3);
  color: #9be8ff;
  font-size: 10.5px;
  line-height: 1.3;
}
.create-agg-quick-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 27px;
  margin-bottom: 9px;
  border-radius: 5px;
  background: rgba(56, 189, 248, 0.08);
  border: 1px dashed rgba(56, 189, 248, 0.38);
  color: #a8ebff;
  font-size: 11px;
  font-weight: 560;
}
.create-agg-quick-btn:hover {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 232, 255, 0.6);
  color: #ffffff;
}
.library-item-wrap {
  display: flex;
  align-items: stretch;
  gap: 3px;
  min-width: 0;
}
.library-item-wrap > .library-item {
  flex: 1;
  min-width: 0;
}
.agg-lib-edit-btn {
  width: 26px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 5px;
  background: rgba(14, 20, 32, 0.55);
  border: 1px solid rgba(148, 174, 214, 0.12);
  color: var(--text-3);
}
.agg-lib-edit-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
</style>
