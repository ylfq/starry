<script setup lang="ts">
/**
 * 左侧节点库侧边栏组件。
 *
 * 布局结构：
 * - 顶部精简标题栏、纯运算模式提示与全文检索框（支持中文名、符号、WGSL 函数名与类型关键词）；
 * - 主体采用「左侧垂直六域图标导航轨 + 右侧分级分类画布」双区结构，严格按当前编辑模式
 *   （着色器编辑 / 自定义纯运算子图）过滤可用节点与领域，同时提供自定义节点的快速新建、拖放添加与一键进入编辑：
 *   - 「全部」视图按可用领域分节呈现并聚合可折叠子分类卡片，支持一键钻取至任意领域；
 *   - 单领域视图顶部提供子分类快捷筛选胶囊（如「运算」领域下 9 个子分类直达），免去在长列表中翻找折叠项；
 *   - 检索态在左侧领域轨实时标注各领域命中数，支持跨领域一键切换。
 */

import { computed, nextTick, ref, watch } from 'vue'
import {
  NODE_CATEGORIES,
  NODE_DOMAINS,
  NODE_DOMAIN_BY_ID,
  aggregateIdFromKind,
  definitionOf,
  isAggregateKind,
  isKind,
  nodeLabel,
  type AggregateNodeDef,
  type Kind,
  type NodeDomainId,
  type NodeDomainSpec,
} from '../graph'
import { endNodeDrag, startNodeDrag } from '../editor/NodeDragTransfer'
import { buildNodeLibraryTooltip, filterNodeCategoriesForMode, type VisibleNodeCategory } from '../editor/NodeSearchIndex'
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
const activeCategoryId = ref<string | null>(null)
const recentKinds = ref<Kind[]>([])

// 「全部」视图下默认折叠低频底层运算组；单领域视图下默认展开核心组，其余可一键通过顶部子分类胶囊直达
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
  // 着色器与自定义纯运算模式下均保留「自定义」领域入口，便于快速新建与管理自定义节点
  nonEmptyDomains.add('aggregate')
  return NODE_DOMAINS.filter(dom => nonEmptyDomains.has(dom.id))
})

watch(
  () => [props.mode, availableDomains.value] as const,
  () => {
    if (activeDomain.value !== 'all' && !availableDomains.value.some(d => d.id === activeDomain.value)) {
      activeDomain.value = 'all'
      activeCategoryId.value = null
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

/** 各领域当前匹配节点数（无搜索词时为当前模式下该领域的节点总数）。 */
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

/** 当前选中领域下的全部匹配子分类（供顶部子分类筛选胶囊展示）。 */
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

/** 「全部」浏览视图下按可用管线领域组织的二层结构。 */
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

      <div v-if="mode === 'aggregate'" class="pure-mode-banner">
        <Icon name="aggregate" :size="12" />
        <span>纯运算模式 · 仅允许无外部依赖运算节点</span>
      </div>

      <label class="search-field">
        <Icon name="search" :size="13.5" />
        <input
          ref="searchBox"
          v-model="query"
          :placeholder="mode === 'aggregate' ? '搜索纯运算或自定义节点…' : '搜索节点、符号或 WGSL…'"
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
      <!-- 左侧垂直领域导航轨 -->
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

      <!-- 右侧分级分类与节点列表区 -->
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
                <div
                  v-for="cat in sec.categories"
                  :key="cat.id"
                  class="library-group"
                  :class="{ 'is-folded': isFolded(cat.id) }"
                  :style="{ '--group-accent': cat.accent }"
                >
                  <button
                    type="button"
                    class="group-head"
                    :aria-expanded="!isFolded(cat.id)"
                    @click="toggleCategory(cat.id)"
                  >
                    <i class="group-accent-bar" aria-hidden="true" />
                    <span class="group-title">{{ cat.name }}</span>
                    <small class="group-count">{{ cat.kinds.length }}</small>
                    <Icon
                      class="group-caret"
                      :class="{ fold: isFolded(cat.id) }"
                      name="chevron"
                      :size="11"
                    />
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
                          <Icon :name="definitionOf(kind).icon ?? kind" :size="cat.layout === 'grid' ? 11.5 : 13" />
                        </span>
                        <span class="item-label">{{ nodeLabel({ kind }) }}</span>
                        <Icon
                          v-if="cat.layout === 'list' && !isAggregateKind(kind)"
                          class="item-add"
                          name="plus"
                          :size="11.5"
                        />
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
                </div>
              </div>
            </section>
          </template>

          <!-- 单领域模式 / 检索结果模式 -->
          <template v-else>
            <div class="domain-section-groups">
              <section
                v-for="cat in visibleCategories"
                :key="cat.id"
                class="library-group"
                :class="{ 'is-folded': isFolded(cat.id) }"
                :style="{ '--group-accent': cat.accent }"
              >
                <div v-if="isSingleSubcatFocused" class="group-head is-static">
                  <i class="group-accent-bar" aria-hidden="true" />
                  <span class="group-title">{{ cat.name }}</span>
                  <small class="group-count">{{ cat.kinds.length }}</small>
                </div>
                <button
                  v-else
                  type="button"
                  class="group-head"
                  :aria-expanded="!isFolded(cat.id)"
                  @click="toggleCategory(cat.id)"
                >
                  <i class="group-accent-bar" aria-hidden="true" />
                  <span class="group-title">{{ cat.name }}</span>
                  <span v-if="term && activeDomain === 'all'" class="group-domain-tag">
                    {{ NODE_DOMAIN_BY_ID[cat.domain].shortLabel }}
                  </span>
                  <small class="group-count">{{ cat.kinds.length }}</small>
                  <Icon
                    v-if="!term"
                    class="group-caret"
                    :class="{ fold: isFolded(cat.id) }"
                    name="chevron"
                    :size="11"
                  />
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
                        <Icon :name="definitionOf(kind).icon ?? kind" :size="cat.layout === 'grid' ? 11.5 : 13" />
                      </span>
                      <span class="item-label">{{ nodeLabel({ kind }) }}</span>
                      <Icon
                        v-if="cat.layout === 'list' && !isAggregateKind(kind)"
                        class="item-add"
                        name="plus"
                        :size="11.5"
                      />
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
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.agg-lib-edit-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
</style>
