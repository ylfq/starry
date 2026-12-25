<script setup lang="ts">
/**
 * 工作室顶部主导航栏与移动端面板切换栏组件。
 * 提供品牌标识、设计台/案例库视图切换、当前文档与管线模式胶囊、自动保存状态、统一导出与快捷键入口。
 */

import { computed } from 'vue'
import { useEditorContext } from '../../editor/state/editorContext'
import { showcaseCases } from '../../showcase'
import Icon from '../common/Icon.vue'

const { editor, shell, mcp } = useEditorContext()
const baseUrl = import.meta.env.BASE_URL
const showcaseCount = showcaseCases.length

const mcpTooltip = computed(() => {
  if (mcp.status.value === 'connected') {
    return {
      text: `MCP 已连接（${mcp.mcpClients.value} 个客户端）`,
      hint: `ws://127.0.0.1:${mcp.port.value} · 点击查看配置与实时日志`,
      placement: 'bottom' as const,
    }
  }
  if (mcp.status.value === 'disabled') {
    return {
      text: 'MCP 本地桥接已关闭',
      hint: '点击启用本地桥接或复制 MCP 客户端配置 JSON',
      placement: 'bottom' as const,
    }
  }
  return {
    text: 'MCP 等待本地客户端连接',
    hint: `ws://127.0.0.1:${mcp.port.value} · 点击查看接入配置并一键复制 JSON`,
    placement: 'bottom' as const,
  }
})
</script>

<template>
  <header class="topbar">
    <div class="brand" aria-label="繁星 Starry">
      <img :src="baseUrl + 'favicon.svg'" width="28" height="28" alt="" />
      <div class="wordmark">
        <strong>繁星</strong>
        <small>STARRY</small>
      </div>
    </div>

    <nav class="view-tabs" aria-label="主工作视图">
      <button
        type="button"
        class="view-tab"
        :class="{ active: shell.view.value === 'studio' }"
        :aria-current="shell.view.value === 'studio' ? 'page' : undefined"
        @click="shell.switchView('studio')"
      >
        <Icon name="nodes" :size="14" />
        <span>设计台</span>
      </button>
      <button
        type="button"
        class="view-tab"
        :class="{ active: shell.view.value === 'scene' }"
        :aria-current="shell.view.value === 'scene' ? 'page' : undefined"
        @click="shell.switchView('scene')"
      >
        <Icon name="scene" :size="14" />
        <span>场景</span>
      </button>
      <button
        type="button"
        class="view-tab"
        :class="{ active: shell.view.value === 'showcase' }"
        :aria-current="shell.view.value === 'showcase' ? 'page' : undefined"
        @click="shell.switchView('showcase')"
      >
        <Icon name="sparkles" :size="14" />
        <span>案例库</span>
        <small class="tab-count">{{ showcaseCount }}</small>
      </button>
      <button
        v-tip="{ text: '打开项目浏览器（切换 / 新建 / 管理着色器、自定义节点与场景）', placement: 'bottom' }"
        type="button"
        class="view-tab projects-entry-btn"
        @click="shell.openDialog('projects')"
      >
        <Icon name="projects" :size="14" />
        <span>项目</span>
      </button>
    </nav>

    <div v-if="shell.view.value === 'studio'" class="breadcrumb">
      <button
        v-tip="{ text: '项目设置、重命名与新建工作台模板', placement: 'bottom' }"
        class="document-button"
        @click="shell.openDialog('document')"
      >
        <Icon name="folder" :size="14" />
        <span class="doc-title-text">{{ editor.doc.value.name }}</span>
        <span class="doc-mode-chip">{{ shell.pipelineShortBadge.value }}</span>
        <Icon name="chevron" :size="12" />
      </button>
      <span class="saved">
        <span class="status-dot" />
        {{ editor.saveStatus.value }}
      </span>
    </div>

    <div v-if="shell.view.value === 'studio'" class="top-actions">
      <button
        v-tip="mcpTooltip"
        type="button"
        class="mcp-pill-btn"
        :class="[`is-${mcp.status.value}`, { 'is-busy': mcp.busyCount.value > 0 }]"
        aria-label="MCP 本地桥接状态与配置"
        @click="shell.openDialog('mcp')"
      >
        <span class="mcp-pill-dot" aria-hidden="true" />
        <Icon name="mcp" :size="13" />
        <span>MCP</span>
        <small v-if="mcp.status.value === 'connected' && mcp.mcpClients.value > 0" class="mcp-pill-count">
          {{ mcp.mcpClients.value }}
        </small>
      </button>
      <button
        v-tip="{ text: '烘焙导出 PNG / MRT 贴图包 / Three.js TSL 代码 / JSON 项目', placement: 'bottom' }"
        class="export-button"
        @click="shell.openDialog('export')"
      >
        <Icon name="export" :size="14" />
        <span>导出</span>
      </button>
      <button
        v-tip="{ text: '操作与快捷键', shortcut: '?', placement: 'bottom' }"
        type="button"
        class="top-icon-btn"
        aria-label="操作与快捷键"
        @click="shell.openDialog('help')"
      >
        <Icon name="keyboard" :size="15" />
      </button>
    </div>
  </header>

  <nav v-if="shell.view.value === 'studio'" class="mobile-tabs" aria-label="工作台面板">
    <button
      v-for="tab in ['library', 'graph', 'inspector'] as const"
      :key="tab"
      :class="{ active: shell.mobile.value === tab }"
      @click="shell.mobile.value = tab"
    >
      <Icon :name="tab === 'library' ? 'library' : tab === 'graph' ? 'nodes' : 'sliders'" :size="14" />
      {{ tab === 'library' ? '节点库' : tab === 'graph' ? '画布' : '视窗与检查器' }}
    </button>
  </nav>
</template>

<style scoped>
.mcp-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 600 11px/1 var(--mono);
  letter-spacing: 0.03em;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.mcp-pill-btn:hover {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
.mcp-pill-btn.is-connected {
  background: rgba(14, 34, 38, 0.85);
  border-color: rgba(46, 229, 157, 0.42);
  color: #dcfff0;
}
.mcp-pill-btn.is-connected:hover {
  border-color: rgba(46, 229, 157, 0.65);
}
.mcp-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}
.mcp-pill-btn.is-connected .mcp-pill-dot {
  background: var(--ok);
  box-shadow: 0 0 7px rgba(46, 229, 157, 0.8);
}
.mcp-pill-btn.is-waiting .mcp-pill-dot,
.mcp-pill-btn.is-connecting .mcp-pill-dot {
  background: var(--warn);
}
.mcp-pill-btn.is-busy .mcp-pill-dot {
  background: var(--accent);
  box-shadow: 0 0 9px rgba(56, 232, 255, 0.9);
}
.mcp-pill-count {
  padding: 1px 4.5px;
  border-radius: 999px;
  background: rgba(46, 229, 157, 0.16);
  border: 1px solid rgba(46, 229, 157, 0.36);
  color: #9bf6cf;
  font: 600 9.5px/1.2 var(--mono);
}
</style>
