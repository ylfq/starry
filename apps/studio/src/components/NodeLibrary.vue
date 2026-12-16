<script setup lang="ts">
/**
 * 左侧节点库侧边栏组件。
 * 按分类折叠展示常用程序化节点，支持实时关键字过滤、WGSL 运算库快速检索、点击添加及拖入画布投放。
 */

import { computed, nextTick, ref } from 'vue'
import { definitionOf, nodeEn, nodeKinds, nodeLabel, type Kind } from '../graph'
import { componentGroup, mathItems, matchesMath, type MathItem } from '../editor/MathLibraryCatalog'
import { endNodeDrag, startNodeDrag } from '../editor/NodeDragTransfer'
import Icon from './Icon.vue'
import MathLibrary from './MathLibrary.vue'

defineEmits<{ add: [kind: Kind, signature?: string]; help: [] }>()

const searchBox = ref<HTMLInputElement>()
const mathLibrary = ref<InstanceType<typeof MathLibrary>>()
const query = ref('')
const collapsed = ref<string[]>([])

interface LibraryEntry {
  key: Kind
  kind: Kind
}

interface LibraryGroup {
  name: string
  en: string
  items: LibraryEntry[]
}

const entry = (kind: Kind): LibraryEntry => ({ key: kind, kind })

const libraryGroups: LibraryGroup[] = [
  { name: '输入', en: 'INPUT', items: ['uv', 'value', 'time', 'uniform'].map(entry) },
  {
    name: '几何与视角',
    en: 'GEOMETRY',
    items: [
      'position',
      'normal',
      'tangent',
      'cameraInfo',
      'fresnel',
      'frontFacing',
      'vertexColor',
      'vertexIndex',
      'attribute',
      'varying',
    ].map(entry),
  },
  {
    name: '坐标变换',
    en: 'SPACE',
    items: [
      'localToWorld',
      'worldToLocal',
      'localToView',
      'worldToView',
      'viewToWorld',
      'toClipSpace',
      'tangentTransform',
    ].map(entry),
  },
  { name: '变换', en: 'TRANSFORM', items: ['transformMatrix', 'transform'].map(entry) },
  {
    name: componentGroup,
    en: 'COMPONENTS',
    items: ['combine', 'combineMatrix', 'split', 'splitMatrix'].map(entry),
  },
  {
    name: '基础运算',
    en: 'MATH',
    items: ['add', 'subtract', 'product', 'divide', 'min', 'max', 'sin', 'cos', 'abs', 'fract'].map(entry),
  },
  {
    name: '噪声',
    en: 'NOISE',
    items: ['whiteNoise', 'valueNoise', 'perlinNoise', 'simplexNoise', 'voronoiNoise'].map(entry),
  },
  { name: '颜色处理', en: 'COLOR', items: ['ramp', 'mix', 'multiply', 'hsv'].map(entry) },
  {
    name: '材质与纹理',
    en: 'MATERIAL',
    items: [
      'mapRange',
      'heightToNormal',
      'normalBlend',
      'parallaxUV',
      'triplanarCoord',
      'triplanarBlend',
      'imageTexture',
    ].map(entry),
  },
  {
    name: '材质着色',
    en: 'SHADERS',
    items: [
      'basicMaterial',
      'lambertMaterial',
      'phongMaterial',
      'toonMaterial',
      'standardMaterial',
      'physicalMaterial',
    ].map(entry),
  },
  { name: '输出', en: 'OUTPUT', items: ['output', 'materialOutput', 'mrtOutput', 'vertexOutput'].map(entry) },
]

const componentItems = mathItems.filter(item => item.component)
const term = computed(() => query.value.trim().toLowerCase())

const matches = computed(() =>
  term.value ? mathItems.filter(item => item.quickSearch && matchesMath(item, term.value)) : [],
)

const quickResults = computed(() => {
  const exact = (item: MathItem) => Number(item.name.toLowerCase() === term.value)
  return [...matches.value].sort((a, b) => exact(b) - exact(a)).slice(0, 4)
})

function searchComponents(q: string): LibraryEntry[] {
  return componentItems.filter(item => matchesMath(item, q)).map(item => entry(item.kind))
}

const groups = computed(() =>
  libraryGroups
    .map(group => {
      const items =
        group.en === 'COMPONENTS' && term.value
          ? searchComponents(term.value)
          : group.items.filter(item => {
              const label = nodeLabel(item)
              const en = nodeEn(item)
              return [label, en, item.kind].join(' ').toLowerCase().includes(term.value)
            })
      const count =
        group.en === 'MATH'
          ? query.value
            ? matches.value.length || items.length
            : mathItems.length
          : items.length
      return { ...group, items, count }
    })
    .filter(group => group.count > 0),
)

function toggleGroup(key: string): void {
  collapsed.value = collapsed.value.includes(key)
    ? collapsed.value.filter(k => k !== key)
    : [...collapsed.value, key]
}

/** 聚焦并全选节点搜索框（供 `/`、`A` 快捷键与画布双击空白触发）。 */
async function focusSearch(): Promise<void> {
  await nextTick()
  searchBox.value?.focus()
  searchBox.value?.select()
}

function clearSearch(): void {
  query.value = ''
  searchBox.value?.blur()
}

defineExpose({ focusSearch })
</script>

<template>
  <aside class="library-panel">
    <div class="panel-heading">
      <div class="eyebrow">NODE LIBRARY</div>
      <div class="heading-line">
        <h2>节点库</h2>
        <span class="count-tag" :title="`共 ${nodeKinds.length} 个聚合节点类型`">{{ nodeKinds.length }}</span>
      </div>
    </div>
    <label class="search-field">
      <Icon name="search" :size="15" />
      <input
        ref="searchBox"
        v-model="query"
        placeholder="搜索节点…"
        aria-label="搜索节点"
        @keydown.esc="clearSearch"
      />
      <kbd v-if="!query">/</kbd>
      <button v-else title="清空搜索" @click.prevent="query = ''"><Icon name="close" :size="12" /></button>
    </label>
    <div class="node-list">
      <div
        v-for="group in groups"
        :key="group.en"
        class="library-group"
        :class="{ 'math-group': group.en === 'MATH' || group.en === 'COMPONENTS' }"
      >
        <button
          class="group-head"
          :aria-expanded="!!query || !collapsed.includes(group.en)"
          @click="toggleGroup(group.en)"
        >
          <Icon
            class="group-caret"
            :class="{ fold: collapsed.includes(group.en) && !query }"
            name="chevron"
            :size="13"
          />
          <span>{{ group.name }}</span>
          <small>{{ String(group.count).padStart(2, '0') }}</small>
        </button>
        <div v-if="query || !collapsed.includes(group.en)" class="group-items">
          <button
            v-if="group.en === 'MATH' && (!query || matches.length)"
            class="browse-math"
            @click="mathLibrary?.open(query)"
          >
            <Icon name="math" :size="16" />
            <span>{{ query ? '查看匹配的 WGSL 运算' : 'WGSL 运算库' }}</span>
            <span aria-hidden="true">›</span>
          </button>
          <button
            v-for="result in group.en === 'MATH' ? quickResults : []"
            :key="result.key"
            class="math-result"
            draggable="true"
            :title="`${result.label} · ${result.signature}（点击或拖入画布添加）`"
            @dragstart="startNodeDrag($event, result.kind)"
            @dragend="endNodeDrag"
            @click="$emit('add', result.kind)"
          >
            {{ result.name }}
          </button>
          <button
            v-for="item in group.items"
            :key="item.key"
            class="library-item"
            draggable="true"
            :title="'点击或拖入画布添加' + nodeLabel(item)"
            @dragstart="startNodeDrag($event, item.kind)"
            @dragend="endNodeDrag"
            @click="$emit('add', item.kind)"
          >
            <span :style="{ '--node-color': definitionOf(item.kind).color }" class="kind-icon">
              <Icon :name="definitionOf(item.kind).icon ?? item.kind" :size="15" />
            </span>
            <span>{{ nodeLabel(item) }}</span>
            <Icon class="item-add" name="plus" :size="13" />
          </button>
        </div>
      </div>
      <p v-if="!groups.length" class="empty-text">没有匹配的节点</p>
    </div>
    <button class="help-link" @click="$emit('help')">
      <Icon name="keyboard" :size="17" />
      <span>操作与快捷键</span>
      <kbd>?</kbd>
    </button>
  </aside>
  <MathLibrary ref="mathLibrary" @add="kind => $emit('add', kind)" />
</template>
