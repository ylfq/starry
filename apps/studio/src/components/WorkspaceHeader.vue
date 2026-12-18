<script setup lang="ts">
/**
 * 画布工作区顶部精简工具条。
 * 负责左右侧栏折叠开关、按需显示的编译/管线阶段提示、节点与连线计数、星河视界切换以及撤销/重做控制。
 * 缩放与适应视图统一归口至画布左下角工具栏，避免同屏重复入口。
 */

import Icon from './Icon.vue'

defineProps<{
  leftCollapsed: boolean
  rightCollapsed: boolean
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

      <!-- 仅在左栏折叠时提供检索快捷按钮，避免与左侧常驻搜索框同屏重复 -->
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

      <span class="graph-count">
        {{ nodeCount }} 节点
        <i>·</i>
        {{ edgeCount }} 连线
        <em v-if="selectedCount > 1" class="sel-pill">已选 {{ selectedCount }}</em>
      </span>

      <span
        v-if="hasVertexOutput"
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
