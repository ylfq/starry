<script setup lang="ts">
/**
 * 画布工作区顶部精简工具条。
 * 负责左右侧栏折叠开关、聚合节点子图钻取面包屑导航、按需显示的编译/管线阶段提示、
 * 节点与连线计数、星图切换以及撤销/重做控制。
 */

import { useEditorContext } from '../../editor/state/editorContext'
import Icon from '../common/Icon.vue'

defineProps<{ galaxyActive: boolean }>()
const emit = defineEmits<{ 'toggle-galaxy': [] }>()

const { editor, scene, shell, actions } = useEditorContext()
</script>

<template>
  <header class="workspace-head">
    <div class="hud-left">
      <button
        v-tip="{ text: shell.leftCollapsed.value ? '展开左侧节点库' : '收起左侧节点库', shortcut: '[', placement: 'bottom' }"
        type="button"
        class="icon-button panel-toggle-btn"
        :class="{ active: !shell.leftCollapsed.value }"
        :aria-label="shell.leftCollapsed.value ? '展开左侧节点库' : '收起左侧节点库'"
        @click="shell.leftCollapsed.value = !shell.leftCollapsed.value"
      >
        <Icon name="panel-left" :size="15" />
      </button>

      <button
        v-if="shell.leftCollapsed.value"
        v-tip="{ text: '检索并添加节点', shortcut: '/', placement: 'bottom' }"
        type="button"
        class="hud-action-btn"
        @click="shell.focusLibrary()"
      >
        <Icon name="search" :size="12" />
        <span>节点</span>
      </button>

      <!-- 从场景跳转编辑着色器时的面包屑与快捷返回按钮 -->
      <nav
        v-if="scene.sceneContext.value && editor.activeMode.value === 'shader'"
        class="scene-ctx-breadcrumb"
        aria-label="场景编辑联动路径"
      >
        <button
          v-tip="'返回场景视图（当前着色器已自动保存）'"
          type="button"
          class="scene-back-btn"
          @click="actions.returnToScene()"
        >
          <Icon name="arrow-left" :size="12" />
          <span>返回场景</span>
        </button>
        <span class="scene-crumb-label">
          <Icon name="scene" :size="12" />
          {{ scene.sceneContext.value.sceneName }}
        </span>
        <span class="crumb-sep">›</span>
        <span class="scene-crumb-shader">{{ editor.doc.value.name }}</span>
      </nav>

      <!-- 自定义节点纯运算子图编辑面包屑导航 -->
      <nav v-if="editor.activeMode.value === 'aggregate'" class="agg-breadcrumb" aria-label="自定义节点编辑路径">
        <button
          v-if="editor.canExitAggregate.value"
          v-tip="'返回上一级画布'"
          type="button"
          class="crumb-back-btn"
          @click="actions.exitAggregate()"
        >
          <Icon name="arrow-left" :size="12" />
          <span>返回</span>
        </button>
        <template v-for="(crumb, idx) in editor.editBreadcrumbs.value" :key="crumb.depth">
          <span v-if="idx > 0" class="crumb-sep">/</span>
          <button
            v-if="idx < editor.editBreadcrumbs.value.length - 1"
            type="button"
            class="crumb-link"
            @click="actions.exitAggregate(crumb.depth)"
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
        {{ editor.graph.value.nodes.length }} 节点
        <i>·</i>
        {{ editor.graph.value.edges.length }} 连线
        <em v-if="editor.selectedIds.value.size > 1" class="sel-pill">已选 {{ editor.selectedIds.value.size }}</em>
      </span>

      <span
        v-if="editor.activeMode.value === 'shader' && shell.hasVertexOutput.value"
        v-tip="{ text: '已启用顶点与片元联合着色管线', placement: 'bottom' }"
        class="status-chip"
      >
        顶点 + 片元
      </span>

      <span v-if="shell.gpuStatus.value === 'initializing'" class="status-chip" role="status">
        渲染器初始化中…
      </span>
      <span v-else-if="shell.compilingCount.value > 0" class="compile-pill" role="status">
        <i class="compile-dot" aria-hidden="true" />
        编译中 ({{ shell.compilingCount.value }})
      </span>
    </div>

    <div class="workspace-tools">
      <button
        v-tip="{ text: '在画布中心创建框架注释 / 便签（框选节点后按 Ctrl+G 可直接打组）', placement: 'bottom' }"
        type="button"
        class="hud-action-btn"
        aria-label="创建注释框架"
        @click="actions.addCommentFrame()"
      >
        <Icon name="frame" :size="13" />
        <span>注释</span>
      </button>
      <button
        v-tip="{ text: galaxyActive ? '返回节点画布' : '查看星图', shortcut: 'G', placement: 'bottom' }"
        type="button"
        class="hud-action-btn galaxy-toggle"
        aria-keyshortcuts="G"
        :aria-pressed="galaxyActive"
        @click="emit('toggle-galaxy')"
      >
        <Icon name="constellation" :size="15" />
        星图
      </button>
      <span class="separator" />
      <button
        v-tip="{ text: '撤销', shortcut: 'Ctrl+Z', placement: 'bottom' }"
        type="button"
        class="icon-button"
        aria-label="撤销"
        :disabled="!editor.canUndo.value"
        @click="editor.undo()"
      >
        <Icon name="undo" :size="15" />
      </button>
      <button
        v-tip="{ text: '重做', shortcut: 'Ctrl+Shift+Z', placement: 'bottom' }"
        type="button"
        class="icon-button"
        aria-label="重做"
        :disabled="!editor.canRedo.value"
        @click="editor.redo()"
      >
        <Icon name="redo" :size="15" />
      </button>
      <span class="separator panel-toggle-btn" />
      <button
        v-tip="{ text: shell.rightCollapsed.value ? '展开右侧视窗与检查器' : '收起右侧视窗与检查器', shortcut: ']', placement: 'bottom' }"
        type="button"
        class="icon-button panel-toggle-btn"
        :class="{ active: !shell.rightCollapsed.value }"
        :aria-label="shell.rightCollapsed.value ? '展开右侧视窗与检查器' : '收起右侧视窗与检查器'"
        @click="shell.rightCollapsed.value = !shell.rightCollapsed.value"
      >
        <Icon name="panel-right" :size="15" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.galaxy-toggle[aria-pressed='true'] {
  color: var(--accent-strong);
  border-color: var(--accent-border);
  background: var(--accent-bg);
}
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
.scene-ctx-breadcrumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px 2px 4px;
  border-radius: 5px;
  background: rgba(52, 211, 153, 0.1);
  border: 1px solid rgba(52, 211, 153, 0.34);
  font-size: 11px;
  min-width: 0;
}
.scene-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  background: rgba(52, 211, 153, 0.2);
  color: #dcffef;
  font-size: 10.5px;
  font-weight: 600;
}
.scene-back-btn:hover {
  background: rgba(52, 211, 153, 0.34);
  color: #ffffff;
}
.scene-crumb-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #9bf6cf;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-crumb-shader {
  color: #eef8ff;
  font-weight: 600;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
