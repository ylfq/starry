<script setup lang="ts">
/**
 * 工作室顶部导航栏与移动端工作区标签栏组件。
 * 提供品牌标识、设计台/案例库主视图切换、文档面包屑设置入口、保存状态及导出入口。
 */

import type { StudioView } from '../editor/useStudioView'
import Icon from './Icon.vue'

/** 移动端面板切换页签。 */
export type MobileTab = 'library' | 'graph' | 'inspector'

defineProps<{
  view: StudioView
  mobile: MobileTab
  docName: string
  saveStatus: string
  showcaseCount: number
}>()

const emit = defineEmits<{
  'switch-view': [view: StudioView]
  'update:mobile': [tab: MobileTab]
  'open-dialog': [kind: 'document' | 'export']
}>()

const baseUrl = import.meta.env.BASE_URL
</script>

<template>
  <header class="topbar">
    <div class="brand" aria-label="繁星 Starry">
      <img :src="baseUrl + 'favicon.svg'" width="34" height="34" alt="" />
      <div class="wordmark">
        <strong>繁星</strong>
        <small>STARRY STUDIO</small>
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
        <Icon name="nodes" :size="15" />
        <span>设计台</span>
      </button>
      <button
        type="button"
        class="view-tab"
        :class="{ active: view === 'showcase' }"
        :aria-current="view === 'showcase' ? 'page' : undefined"
        @click="emit('switch-view', 'showcase')"
      >
        <Icon name="sparkles" :size="15" />
        <span>案例库</span>
        <small class="tab-count">{{ showcaseCount }}</small>
      </button>
    </nav>
    <div v-if="view === 'studio'" class="breadcrumb">
      <Icon name="folder" :size="16" />
      <span>工作空间</span>
      <i>/</i>
      <button class="document-button" title="项目设置" @click="emit('open-dialog', 'document')">
        {{ docName }}
        <Icon name="chevron" :size="13" />
      </button>
    </div>
    <div class="top-actions">
      <template v-if="view === 'studio'">
        <span class="saved">
          <span class="status-dot" />
          {{ saveStatus }}
        </span>
        <button class="export-button" @click="emit('open-dialog', 'export')">
          <Icon name="export" :size="16" />
          导出
          <Icon name="chevron" :size="13" />
        </button>
      </template>
      <button v-else type="button" class="return-studio-button" @click="emit('switch-view', 'studio')">
        <Icon name="nodes" :size="14" />
        <span>返回设计台</span>
        <small>{{ docName }}</small>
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
      <Icon :name="tab === 'library' ? 'library' : tab === 'graph' ? 'nodes' : 'sliders'" :size="15" />
      {{ tab === 'library' ? '节点库' : tab === 'graph' ? '画布' : '预览与属性' }}
    </button>
  </nav>
</template>
