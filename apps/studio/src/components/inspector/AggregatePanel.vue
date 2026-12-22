<script setup lang="ts">
/**
 * 自定义聚合节点右侧业务面板容器。
 * 按当前编辑模式在「节点接口编辑器（模式 A）」与「项目/个人库管理（模式 B）」之间切换，
 * 并通过 `:deep()` 共享两视图共用的定义卡片与折叠标题样式。
 */

import { useEditorContext } from '../../editor/state/editorContext'
import AggregateInterfaceEditor from './AggregateInterfaceEditor.vue'
import AggregateLibraryBrowser from './AggregateLibraryBrowser.vue'

const { editor } = useEditorContext()
</script>

<template>
  <section class="properties aggregate-panel">
    <AggregateInterfaceEditor
      v-if="editor.activeMode.value === 'aggregate' && editor.activeAggregate.value"
      :aggregate="editor.activeAggregate.value"
    />
    <AggregateLibraryBrowser v-else />
  </section>
</template>

<style scoped>
.aggregate-panel :deep(.def-block) {
  margin-top: 13px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.aggregate-panel :deep(.def-block-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aggregate-panel :deep(.def-block-toggle) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  margin-left: -4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-1);
  font-size: 12px;
  cursor: pointer;
}
.aggregate-panel :deep(.def-block-toggle:hover) {
  background: rgba(148, 174, 214, 0.08);
}
.aggregate-panel :deep(.def-block-toggle:hover .sec-caret) {
  color: var(--text-1);
}
.aggregate-panel :deep(.def-count) {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 10px var(--mono);
}
.aggregate-panel :deep(.def-add-btn) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 4px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.32);
  color: #d8f9ff;
  font-size: 11px;
  font-weight: 560;
}
.aggregate-panel :deep(.def-add-btn:hover:enabled) {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.aggregate-panel :deep(.def-add-btn:disabled) {
  opacity: 0.45;
  cursor: not-allowed;
}
.aggregate-panel :deep(.empty-port-hint) {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}
.aggregate-panel :deep(.def-card-list) {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 9px;
}
.aggregate-panel :deep(.def-card) {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--border);
}
.aggregate-panel :deep(.def-card.folded) {
  padding: 6px 8px;
}
.aggregate-panel :deep(.def-card-top) {
  display: flex;
  align-items: center;
  gap: 5px;
}
.aggregate-panel :deep(.type-dot) {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.aggregate-panel :deep(.def-name-input) {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #070a10;
  color: var(--text-1);
  font-size: 11.5px;
}
.aggregate-panel :deep(.def-icon-btn) {
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  flex-shrink: 0;
}
.aggregate-panel :deep(.def-icon-btn:hover:enabled) {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.aggregate-panel :deep(.def-icon-btn:disabled) {
  opacity: 0.35;
  cursor: not-allowed;
}
.aggregate-panel :deep(.def-icon-btn.saved) {
  color: #fbbf24;
  border-color: rgba(251, 191, 36, 0.4);
  background: rgba(251, 191, 36, 0.1);
}
.aggregate-panel :deep(.def-icon-btn.danger:hover:enabled) {
  background: rgba(255, 107, 125, 0.18);
  border-color: rgba(255, 107, 125, 0.44);
  color: #ffd8df;
}
.aggregate-panel :deep(.ref-pill) {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.07);
  color: var(--text-3);
  font: 10px var(--mono);
}
.aggregate-panel :deep(.ref-pill.active) {
  background: var(--accent-bg);
  color: var(--accent);
}
.aggregate-panel :deep(.builtin-toggle) {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 4px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 560;
}
.aggregate-panel :deep(.builtin-toggle:hover) {
  background: var(--surface);
  color: var(--text-1);
}
.aggregate-panel :deep(.builtin-toggle small) {
  margin-left: auto;
  color: var(--text-3);
  font: 10px var(--mono);
}
.aggregate-panel :deep(.builtin-caret),
.aggregate-panel :deep(.sec-caret) {
  flex-shrink: 0;
  color: var(--text-3);
  transition: transform 0.14s ease;
}
.aggregate-panel :deep(.builtin-caret.folded),
.aggregate-panel :deep(.sec-caret.folded) {
  transform: rotate(-90deg);
}
</style>
