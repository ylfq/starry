<script setup lang="ts">
/**
 * 工作室顶部主导航栏与移动端面板切换栏组件。
 * 提供品牌标识、设计台/案例库视图切换、当前文档与管线模式胶囊、自动保存状态、统一导出与快捷键入口。
 */

import type { StudioView } from '../editor/useStudioView'
import Icon from './Icon.vue'

/** 移动端单栏模式下的面板页签类型。 */
export type MobileTab = 'library' | 'graph' | 'inspector'

defineProps<{
  view: StudioView
  mobile: MobileTab
  docName: string
  pipelineBadge: string
  saveStatus: string
  showcaseCount: number
}>()

const emit = defineEmits<{
  'switch-view': [view: StudioView]
  'update:mobile': [tab: MobileTab]
  'open-dialog': [kind: 'document' | 'export' | 'help']
}>()

const baseUrl = import.meta.env.BASE_URL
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
        :class="{ active: view === 'studio' }"
        :aria-current="view === 'studio' ? 'page' : undefined"
        @click="emit('switch-view', 'studio')"
      >
        <Icon name="nodes" :size="14" />
        <span>设计台</span>
      </button>
      <button
        type="button"
        class="view-tab"
        :class="{ active: view === 'showcase' }"
        :aria-current="view === 'showcase' ? 'page' : undefined"
        @click="emit('switch-view', 'showcase')"
      >
        <Icon name="sparkles" :size="14" />
        <span>案例库</span>
        <small class="tab-count">{{ showcaseCount }}</small>
      </button>
    </nav>

    <div v-if="view === 'studio'" class="breadcrumb">
      <button
        v-tip="{ text: '项目设置、重命名与新建工作台模板', placement: 'bottom' }"
        class="document-button"
        @click="emit('open-dialog', 'document')"
      >
        <Icon name="folder" :size="14" />
        <span class="doc-title-text">{{ docName }}</span>
        <span class="doc-mode-chip">{{ pipelineBadge }}</span>
        <Icon name="chevron" :size="12" />
      </button>
      <span class="saved">
        <span class="status-dot" />
        {{ saveStatus }}
      </span>
    </div>

    <div v-if="view === 'studio'" class="top-actions">
      <button
        v-tip="{ text: '烘焙导出 PNG / MRT 贴图包 / Three.js TSL 代码 / JSON 项目', placement: 'bottom' }"
        class="export-button"
        @click="emit('open-dialog', 'export')"
      >
        <Icon name="export" :size="14" />
        <span>导出</span>
      </button>
      <button
        v-tip="{ text: '操作与快捷键', shortcut: '?', placement: 'bottom' }"
        type="button"
        class="top-icon-btn"
        aria-label="操作与快捷键"
        @click="emit('open-dialog', 'help')"
      >
        <Icon name="keyboard" :size="15" />
      </button>
    </div>
  </header>

  <nav v-if="view === 'studio'" class="mobile-tabs" aria-label="工作台面板">
    <button
      v-for="tab in ['library', 'graph', 'inspector'] as const"
      :key="tab"
      :class="{ active: mobile === tab }"
      @click="emit('update:mobile', tab)"
    >
      <Icon :name="tab === 'library' ? 'library' : tab === 'graph' ? 'nodes' : 'sliders'" :size="14" />
      {{ tab === 'library' ? '节点库' : tab === 'graph' ? '画布' : '视窗与检查器' }}
    </button>
  </nav>
</template>
