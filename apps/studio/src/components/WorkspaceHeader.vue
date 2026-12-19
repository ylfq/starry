<script setup lang="ts">
/**
 * 画布工作区顶部精简工具条。
 * 负责左右侧栏折叠开关、聚合节点子图钻取面包屑导航、按需显示的编译/管线阶段提示、
 * 节点与连线计数、星河视界切换以及撤销/重做控制。
 */

import type { EditBreadcrumbItem } from '../editor/useGraphEditor'
import Icon from './Icon.vue'

defineProps<{
  leftCollapsed: boolean
  rightCollapsed: boolean
  mode: 'shader' | 'aggregate'
  breadcrumbs: readonly EditBreadcrumbItem[]
  canExitAggregate: boolean
  hasVertexOutput: boolean
  compilingCount: number
  gpuInitializing: boolean
  nodeCount: number
  edgeCount: number
  selectedCount: number
  galaxyActive: boolean
  canUndo: boolean
  canRedo: boolean
}>()

const emit = defineEmits<{
  'toggle-left': []
  'toggle-right': []
  'focus-library': []
  'toggle-galaxy': []
  'exit-aggregate': [toDepth?: number]
  undo: []
  redo: []
}>()
</script>

<template>
  <header class="workspace-head">
    <div class="hud-left">
      <button
        v-tip="{ text: leftCollapsed ? '展开左侧节点库' : '收起左侧节点库', shortcut: '[', placement: 'bottom' }"
        type="button"
        class="icon-button panel-toggle-btn"
        :class="{ active: !leftCollapsed }"
        :aria-label="leftCollapsed ? '展开左侧节点库' : '收起左侧节点库'"
        @click="emit('toggle-left')"
      >
        <Icon name="panel-left" :size="15" />
      </button>

      <button
        v-if="leftCollapsed"
        v-tip="{ text: '检索并添加节点', shortcut: '/', placement: 'bottom' }"
        type="button"
        class="hud-action-btn"
        @click="emit('focus-library')"
      >
        <Icon name="search" :size="12" />
        <span>节点</span>
      </button>

      <!-- 自定义节点纯运算子图编辑面包屑导航 -->
      <nav v-if="mode === 'aggregate'" class="agg-breadcrumb" aria-label="自定义节点编辑路径">
        <button
          v-if="canExitAggregate"
          v-tip="'返回上一级画布'"
          type="button"
          class="crumb-back-btn"
          @click="emit('exit-aggregate')"
        >
          <Icon name="arrow-left" :size="12" />
          <span>返回</span>
        </button>
        <template v-for="(crumb, idx) in breadcrumbs" :key="crumb.depth">
          <span v-if="idx > 0" class="crumb-sep">/</span>
          <button
            v-if="idx < breadcrumbs.length - 1"
            type="button"
            class="crumb-link"
            @click="emit('exit-aggregate', crumb.depth)"
          >
            {{ crumb.label }}
          </button>
          <span v-else class="crumb-current">
            <Icon name="aggregate" :size="12" />
            {{ crumb.label }}
          </span>
        </template>
        <span class="pure-tag">纯运算</span>
      </nav>

      <span class="graph-count">
        {{ nodeCount }} 节点
        <i>·</i>
        {{ edgeCount }} 连线
        <em v-if="selectedCount > 1" class="sel-pill">已选 {{ selectedCount }}</em>
      </span>

      <span
        v-if="mode === 'shader' && hasVertexOutput"
        v-tip="{ text: '已启用顶点与片元联合着色管线', placement: 'bottom' }"
        class="status-chip"
      >
        顶点 + 片元
      </span>

      <span v-if="gpuInitializing" class="status-chip" role="status">
        渲染器初始化中…
      </span>
      <span v-else-if="compilingCount > 0" class="compile-pill" role="status">
        <i class="compile-dot" aria-hidden="true" />
        编译中 ({{ compilingCount }})
      </span>
    </div>

    <div class="workspace-tools">
      <button
        v-tip="{ text: galaxyActive ? '退出星座星河宏观视界' : '进入星座星河宏观视界', shortcut: 'G', placement: 'bottom' }"
        type="button"
        class="hud-action-btn"
        :class="{ active: galaxyActive }"
        :aria-pressed="galaxyActive"
        @click="emit('toggle-galaxy')"
      >
        <Icon name="galaxy" :size="13" />
        <span>星河</span>
      </button>
      <span class="separator" />
      <button
        v-tip="{ text: '撤销', shortcut: 'Ctrl+Z', placement: 'bottom' }"
        type="button"
        class="icon-button"
        aria-label="撤销"
        :disabled="!canUndo"
        @click="emit('undo')"
      >
        <Icon name="undo" :size="15" />
      </button>
      <button
        v-tip="{ text: '重做', shortcut: 'Ctrl+Shift+Z', placement: 'bottom' }"
        type="button"
        class="icon-button"
        aria-label="重做"
        :disabled="!canRedo"
        @click="emit('redo')"
      >
        <Icon name="redo" :size="15" />
      </button>
      <span class="separator panel-toggle-btn" />
      <button
        v-tip="{ text: rightCollapsed ? '展开右侧视窗与检查器' : '收起右侧视窗与检查器', shortcut: ']', placement: 'bottom' }"
        type="button"
        class="icon-button panel-toggle-btn"
        :class="{ active: !rightCollapsed }"
        :aria-label="rightCollapsed ? '展开右侧视窗与检查器' : '收起右侧视窗与检查器'"
        @click="emit('toggle-right')"
      >
        <Icon name="panel-right" :size="15" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.agg-breadcrumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px 2px 4px;
  border-radius: 5px;
  background: rgba(56, 189, 248, 0.08);
  border: 1px solid rgba(56, 189, 248, 0.28);
  font-size: 11px;
  min-width: 0;
}
.crumb-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(56, 189, 248, 0.14);
  color: #daf8ff;
  font-size: 10.5px;
  font-weight: 600;
}
.crumb-back-btn:hover {
  background: rgba(56, 189, 248, 0.26);
  color: #ffffff;
}
.crumb-link {
  color: var(--text-2);
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 11px;
}
.crumb-link:hover {
  color: var(--text-1);
  background: rgba(148, 174, 214, 0.12);
}
.crumb-sep {
  color: var(--text-3);
  font-size: 10px;
}
.crumb-current {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #ecfaff;
  font-weight: 600;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pure-tag {
  padding: 0 5px;
  border-radius: 3px;
  background: rgba(56, 189, 248, 0.16);
  color: #7ee3ff;
  font: 600 9.5px/16px var(--mono);
}
</style>
