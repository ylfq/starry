<script setup lang="ts">
/**
 * 节点库单个可折叠子分类卡片组件（纯 props/emits）。
 * 统一承载「全部领域总览」「单领域视图」与「搜索结果」下的分类标题、节点网格/列表与聚合节点快捷编辑入口。
 */

import {
  NODE_DOMAIN_BY_ID,
  aggregateIdFromKind,
  definitionOf,
  isAggregateKind,
  nodeLabel,
  type Kind,
} from '../../graph'
import { endNodeDrag, startNodeDrag } from '../../adapters/NodeDragTransfer'
import { buildNodeLibraryTooltip, type VisibleNodeCategory } from '../../editor/library/NodeSearchIndex'
import Icon from '../common/Icon.vue'

defineProps<{
  category: VisibleNodeCategory
  folded: boolean
  staticHead?: boolean
  showDomainTag?: boolean
  showCaret?: boolean
}>()

const emit = defineEmits<{
  toggle: [catId: string]
  add: [kind: Kind]
  'edit-aggregate': [aggId: string]
}>()
</script>

<template>
  <section
    class="library-group"
    :class="{ 'is-folded': folded }"
    :style="{ '--group-accent': category.accent }"
  >
    <div v-if="staticHead" class="group-head is-static">
      <i class="group-accent-bar" aria-hidden="true" />
      <span class="group-title">{{ category.name }}</span>
      <small class="group-count">{{ category.kinds.length }}</small>
    </div>
    <button
      v-else
      type="button"
      class="group-head"
      :aria-expanded="!folded"
      @click="emit('toggle', category.id)"
    >
      <i class="group-accent-bar" aria-hidden="true" />
      <span class="group-title">{{ category.name }}</span>
      <span v-if="showDomainTag" class="group-domain-tag">
        {{ NODE_DOMAIN_BY_ID[category.domain].shortLabel }}
      </span>
      <small class="group-count">{{ category.kinds.length }}</small>
      <Icon
        v-if="showCaret !== false"
        class="group-caret"
        :class="{ fold: folded }"
        name="chevron"
        :size="11"
      />
    </button>

    <div
      v-if="!folded"
      class="group-items"
      :class="{ 'is-grid': category.layout === 'grid' }"
    >
      <div
        v-for="kind in category.kinds"
        :key="kind"
        class="library-item-wrap"
        :class="{ 'has-edit': isAggregateKind(kind) }"
      >
        <button
          v-tip="buildNodeLibraryTooltip(kind)"
          type="button"
          class="library-item"
          :class="{ 'is-compact': category.layout === 'grid' }"
          :style="{ '--node-color': definitionOf(kind).color }"
          draggable="true"
          @dragstart="startNodeDrag($event, kind)"
          @dragend="endNodeDrag"
          @click="emit('add', kind)"
        >
          <span class="kind-icon">
            <Icon :name="definitionOf(kind).icon ?? kind" :size="category.layout === 'grid' ? 11.5 : 13" />
          </span>
          <span class="item-label">{{ nodeLabel({ kind }) }}</span>
          <Icon
            v-if="category.layout === 'list' && !isAggregateKind(kind)"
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
</template>

<style scoped>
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
