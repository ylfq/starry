<script setup lang="ts">
/**
 * 左侧节点库侧边栏组件。
 *
 * 布局结构：
 * - 顶部精简标题栏、纯运算模式提示与全文检索框（支持中文名、符号、WGSL 函数名与类型关键词）；
 * - 主体采用「左侧垂直六域图标导航轨 + 右侧分级分类画布」双区结构，严格按当前编辑模式
 *   （着色器编辑 / 自定义纯运算子图）过滤可用节点与领域，同时提供自定义节点的快速新建、拖放添加与一键进入编辑。
 */

import { computed, nextTick, ref, watch } from 'vue'
import {
  NODE_CATEGORIES,
  NODE_DOMAINS,
  NODE_DOMAIN_BY_ID,
  definitionOf,
  isKind,
  nodeLabel,
  type Kind,
  type NodeDomainId,
  type NodeDomainSpec,
} from '../../graph'
import { endNodeDrag, startNodeDrag } from '../../adapters/NodeDragTransfer'
import {
  buildNodeLibraryTooltip,
  filterNodeCategoriesForMode,
  type VisibleNodeCategory,
} from '../../editor/library/NodeSearchIndex'
import { useEditorContext } from '../../editor/state/editorContext'
import Icon from '../common/Icon.vue'
import NodeLibraryCategoryGroup from './NodeLibraryCategoryGroup.vue'

const { editor, actions } = useEditorContext()

const searchBox = ref<HTMLInputElement>()
const listEl = ref<HTMLElement>()

// ==================== 检索状态、领域页签与默认折叠规则 ====================

const query = ref('')
const activeDomain = ref<'all' | NodeDomainId>('all')
const activeCategoryId = ref<string | null>(null)
const recentKinds = ref<Kind[]>([])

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
  void editor.registryTick.value
  return filterNodeCategoriesForMode('', editor.activeMode.value, {
    docAggregates: editor.docAggregates.value,
    libraryAggregates: editor.libraryAggregates.value,
    activeAggregateId: editor.activeAggregateId.value,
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
  nonEmptyDomains.add('aggregate')
  return NODE_DOMAINS.filter(dom => nonEmptyDomains.has(dom.id))
})

watch(
  () => [editor.activeMode.value, availableDomains.value] as const,
  () => {
    if (activeDomain.value !== 'all' && !availableDomains.value.some(d => d.id === activeDomain.value)) {
      activeDomain.value = 'all'
      activeCategoryId.value = null
    }
  },
)

// ==================== 模式过滤、关键词命中统计与最近使用 ====================

const allMatchingCategories = computed(() => {
  void editor.registryTick.value
  return filterNodeCategoriesForMode(query.value, editor.activeMode.value, {
    docAggregates: editor.docAggregates.value,
    libraryAggregates: editor.libraryAggregates.value,
    activeAggregateId: editor.activeAggregateId.value,
  })
})

const globalMatchCount = computed(() =>
  allMatchingCategories.value.reduce((acc, cat) => acc + cat.kinds.length, 0),
)

const domainMatchCounts = computed<Record<NodeDomainId, number>>(() => {
  const counts: Record<NodeDomainId, number> = {
    io: 0,
    space: 0,
    math: 0,
    surface: 0,
    shader: 0,
    aggregate: 0,
  }
  for (const cat of allMatchingCategories.value) {
    counts[cat.domain] += cat.kinds.length
  }
  return counts
})

const activeDomainSpec = computed<NodeDomainSpec | null>(() =>
  activeDomain.value === 'all' ? null : NODE_DOMAIN_BY_ID[activeDomain.value],
)

const domainCategories = computed<readonly VisibleNodeCategory[]>(() => {
  if (activeDomain.value === 'all') return []
  return allMatchingCategories.value.filter(cat => cat.domain === activeDomain.value)
})

const visibleCategories = computed<readonly VisibleNodeCategory[]>(() => {
  if (activeDomain.value === 'all') return allMatchingCategories.value
  const cats = domainCategories.value
  if (!term.value && activeCategoryId.value) {
    const focused = cats.filter(cat => cat.id === activeCategoryId.value)
    if (focused.length > 0) return focused
  }
  return cats
})

const domainSections = computed(() => {
  const byDomain = new Map<NodeDomainId, VisibleNodeCategory[]>()
  for (const cat of visibleCategories.value) {
    let bucket = byDomain.get(cat.domain)
    if (!bucket) {
      bucket = []
      byDomain.set(cat.domain, bucket)
    }
    bucket.push(cat)
  }
  return availableDomains.value
    .map(domain => {
      const categories = byDomain.get(domain.id) ?? []
      const count = categories.reduce((sum, c) => sum + c.kinds.length, 0)
      return { domain, categories, count }
    })
    .filter(section => section.categories.length > 0)
})

const visibleNodeCount = computed(() =>
  visibleCategories.value.reduce((acc, cat) => acc + cat.kinds.length, 0),
)

const visibleRecentKinds = computed(() =>
  recentKinds.value.filter(kind => modeAllowedKinds.value.has(kind) && isKind(kind)),
)

const isSingleSubcatFocused = computed(
  () => !term.value && activeDomain.value !== 'all' && activeCategoryId.value !== null,
)

const activeFoldSet = computed(() => foldedByScope.value[activeDomain.value] ?? foldedByScope.value.all!)

function isFolded(catId: string): boolean {
  if (term.value || isSingleSubcatFocused.value) return false
  return activeFoldSet.value.has(catId)
}

function toggleCategory(catId: string): void {
  if (term.value || isSingleSubcatFocused.value) return
  const scope = activeDomain.value
  const next = new Set(foldedByScope.value[scope])
  if (next.has(catId)) next.delete(catId)
  else next.add(catId)
  foldedByScope.value = { ...foldedByScope.value, [scope]: next }
}

const canFoldToggle = computed(
  () => !term.value && !isSingleSubcatFocused.value && visibleCategories.value.length > 1,
)

const allVisibleFolded = computed(() => {
  if (!canFoldToggle.value) return false
  const set = activeFoldSet.value
  return visibleCategories.value.every(cat => set.has(cat.id))
})

function toggleAllVisible(): void {
  if (!canFoldToggle.value) return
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
  if (activeDomain.value === domain && activeCategoryId.value === null) return
  activeDomain.value = domain
  activeCategoryId.value = null
  if (listEl.value) listEl.value.scrollTop = 0
}

function selectSubcategory(catId: string | null): void {
  activeCategoryId.value = activeCategoryId.value === catId ? null : catId
  if (listEl.value) listEl.value.scrollTop = 0
}

function recordRecent(kind: Kind): void {
  recentKinds.value = [kind, ...recentKinds.value.filter(k => k !== kind)].slice(0, 4)
}

function handleAdd(kind: Kind): void {
  recordRecent(kind)
  actions.add(kind)
}

function handleSearchEnter(): void {
  const firstKind = visibleCategories.value[0]?.kinds[0]
  if (firstKind) {
    handleAdd(firstKind)
  } else if (activeDomain.value !== 'all' && allMatchingCategories.value[0]?.kinds[0]) {
    activeDomain.value = 'all'
    activeCategoryId.value = null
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
          :disabled="!canFoldToggle"
          :aria-label="allVisibleFolded ? '展开当前全部分类' : '折叠当前全部分类'"
          @click="toggleAllVisible"
        >
          <Icon name="fold" :size="13" />
        </button>
      </div>

      <div v-if="editor.activeMode.value === 'aggregate'" class="pure-mode-banner">
        <Icon name="aggregate" :size="12" />
        <span>纯运算模式 · 仅允许无外部依赖运算节点</span>
      </div>

      <label class="lib-search-field">
        <Icon name="search" :size="13.5" />
        <input
          ref="searchBox"
          v-model="query"
          :placeholder="editor.activeMode.value === 'aggregate' ? '搜索纯运算或自定义节点…' : '搜索节点、符号或 WGSL…'"
          aria-label="搜索节点"
          @keydown.esc="clearSearch"
          @keydown.enter.prevent="handleSearchEnter"
        />
        <kbd v-if="!query" v-tip="{ text: '快速检索节点', shortcut: '/', placement: 'bottom' }">/</kbd>
        <button v-else v-tip="'清空搜索'" type="button" @click.prevent="query = ''">
          <Icon name="close" :size="12" />
        </button>
      </label>
    </header>

    <div class="library-body">
      <nav class="domain-rail" aria-label="节点领域导航">
        <button
          v-tip="{
            text: '全部领域',
            badge: `${globalMatchCount} 节点`,
            description: '按管线领域总览当前模式全部可用节点',
            placement: 'right',
          }"
          type="button"
          class="domain-tab"
          :class="{ active: activeDomain === 'all' }"
          style="--dom-accent: #38e8ff"
          :aria-current="activeDomain === 'all' ? 'true' : undefined"
          @click="selectDomain('all')"
        >
          <Icon name="grid" :size="15" />
          <span class="domain-tab-label">全部</span>
          <span v-if="term && globalMatchCount > 0" class="domain-match-badge">{{ globalMatchCount }}</span>
        </button>

        <span class="domain-rail-sep" aria-hidden="true" />

        <button
          v-for="dom in availableDomains"
          :key="dom.id"
          v-tip="{
            text: `${dom.shortLabel} · ${dom.label}`,
            badge: `${domainMatchCounts[dom.id]} 节点`,
            accent: dom.accent,
            placement: 'right',
          }"
          type="button"
          class="domain-tab"
          :class="{
            active: activeDomain === dom.id,
            'is-dimmed': !!term && domainMatchCounts[dom.id] === 0,
          }"
          :style="{ '--dom-accent': dom.accent }"
          :aria-current="activeDomain === dom.id ? 'true' : undefined"
          @click="selectDomain(dom.id)"
        >
          <Icon :name="dom.icon" :size="15" />
          <span class="domain-tab-label">{{ dom.shortLabel }}</span>
          <span v-if="term && domainMatchCounts[dom.id] > 0" class="domain-match-badge">
            {{ domainMatchCounts[dom.id] }}
          </span>
        </button>
      </nav>

      <div class="library-content">
        <div
          v-if="activeDomainSpec"
          class="domain-subbar"
          :style="{ '--dom-accent': activeDomainSpec.accent }"
        >
          <div class="domain-subbar-head">
            <span class="domain-dot" aria-hidden="true" />
            <strong class="domain-subbar-title">{{ activeDomainSpec.label }}</strong>
            <span class="domain-subbar-count">{{ domainMatchCounts[activeDomainSpec.id] }}</span>
          </div>

          <div
            v-if="!term && domainCategories.length > 1"
            class="subcat-chips"
            role="tablist"
            :aria-label="`${activeDomainSpec.shortLabel}子分类筛选`"
          >
            <button
              type="button"
              role="tab"
              class="subcat-chip"
              :class="{ active: activeCategoryId === null }"
              :aria-selected="activeCategoryId === null"
              @click="selectSubcategory(null)"
            >
              全部
            </button>
            <button
              v-for="cat in domainCategories"
              :key="cat.id"
              v-tip="{ text: cat.name, badge: `${cat.kinds.length} 项`, accent: activeDomainSpec.accent, placement: 'bottom' }"
              type="button"
              role="tab"
              class="subcat-chip"
              :class="{ active: activeCategoryId === cat.id }"
              :aria-selected="activeCategoryId === cat.id"
              @click="selectSubcategory(cat.id)"
            >
              {{ cat.shortName }}
            </button>
          </div>
        </div>

        <div ref="listEl" class="node-list">
          <button
            v-if="!term && (activeDomain === 'aggregate' || activeDomain === 'all')"
            type="button"
            class="create-agg-quick-btn"
            @click="actions.createAggregate()"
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
                @dragstart="startNodeDrag($event, kind)"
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

          <!-- 「全部」浏览模式：按可用领域分节呈现二级分类结构 -->
          <template v-if="!term && activeDomain === 'all'">
            <section
              v-for="sec in domainSections"
              :key="sec.domain.id"
              class="domain-section"
              :style="{ '--dom-accent': sec.domain.accent }"
            >
              <header class="domain-section-head">
                <span class="domain-dot" aria-hidden="true" />
                <span class="domain-section-name">{{ sec.domain.shortLabel }}</span>
                <span class="domain-section-desc">{{ sec.domain.label }}</span>
                <button
                  v-tip="{ text: `进入「${sec.domain.shortLabel}」领域视图`, accent: sec.domain.accent, placement: 'right' }"
                  type="button"
                  class="domain-enter-btn"
                  @click="selectDomain(sec.domain.id)"
                >
                  <span>{{ sec.count }}</span>
                  <Icon name="right" :size="11" />
                </button>
              </header>

              <div class="domain-section-groups">
                <NodeLibraryCategoryGroup
                  v-for="cat in sec.categories"
                  :key="cat.id"
                  :category="cat"
                  :folded="isFolded(cat.id)"
                  @toggle="toggleCategory"
                  @add="handleAdd"
                  @edit-aggregate="actions.enterAggregate"
                />
              </div>
            </section>
          </template>

          <!-- 单领域模式 / 检索结果模式 -->
          <template v-else>
            <div class="domain-section-groups">
              <NodeLibraryCategoryGroup
                v-for="cat in visibleCategories"
                :key="cat.id"
                :category="cat"
                :folded="isFolded(cat.id)"
                :static-head="isSingleSubcatFocused"
                :show-domain-tag="Boolean(term && activeDomain === 'all')"
                :show-caret="!term"
                @toggle="toggleCategory"
                @add="handleAdd"
                @edit-aggregate="actions.enterAggregate"
              />
            </div>
          </template>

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
              @click="actions.createAggregate()"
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
      </div>
    </div>
  </aside>
</template>

<style scoped>
.lib-search-field {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 8px 0 9px;
  border-radius: var(--radius-sm);
  background: #070a10;
  border: 1px solid var(--border);
  color: var(--text-3);
  transition:
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}
.lib-search-field:focus-within {
  border-color: rgba(56, 232, 255, 0.56);
  box-shadow: 0 0 0 2px rgba(56, 232, 255, 0.12);
  color: var(--accent);
}
.lib-search-field input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text-1);
  font-size: 12px;
  outline: none;
}
.lib-search-field input::placeholder {
  color: var(--text-3);
}
.lib-search-field kbd {
  flex-shrink: 0;
  font: 10px/1 var(--mono);
  padding: 3px 5px;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-3);
}
.lib-search-field button {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 4px;
  color: var(--text-3);
}
.lib-search-field button:hover {
  color: var(--text-1);
  background: var(--raised);
}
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
  margin-bottom: 8px;
  border-radius: 6px;
  background: rgba(56, 189, 248, 0.08);
  border: 1px dashed rgba(56, 189, 248, 0.38);
  color: #a8ebff;
  font-size: 11px;
  font-weight: 560;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.create-agg-quick-btn:hover {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 232, 255, 0.6);
  color: #ffffff;
}
</style>
