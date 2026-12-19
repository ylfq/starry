<script setup lang="ts">
/**
 * 自定义聚合节点管理与输入/输出端口接口编辑面板。
 * - 在着色器模式下：管理当前项目中的聚合节点与浏览器个人聚合库，支持新建、导入、复制、添加至画布与双击/点击进入内部纯运算子图；
 * - 在聚合节点模式下：编辑当前聚合节点的名称/主题色/说明，以及与「聚合输入 / 聚合输出」双向同步的 19 种 WGSL 端口与独立预览模拟源。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import {
  AGGREGATE_COLOR_PRESETS,
  AGGREGATE_INPUT_KIND,
  aggregateKindOf,
  previewSourcesForType,
  sanitizeAggregatePortKey,
  uniformValueToLanes,
  type AggregateNodeDef,
  type AggregatePortDef,
  type AggregatePreviewSource,
  type GNode,
  type MaterialUniformValue,
} from '../graph'
import { buildCustomPropertyTip } from '../editor/PortDescriptions'
import { portTypes } from '../editor/PortTypes'
import { isScalarType, laneType, matrixSize, type MathType, type MatrixType, type VectorType } from '../math'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import StudioSelect, { type StudioSelectGroup, type StudioSelectOption } from './StudioSelect.vue'
import TupleField from './TupleField.vue'

const props = defineProps<{
  mode: 'shader' | 'aggregate'
  activeAggregate: AggregateNodeDef | null
  canExit: boolean
  docAggregates: readonly AggregateNodeDef[]
  libraryAggregates: readonly AggregateNodeDef[]
  nodes: readonly GNode[]
  rootAggregateId?: string | undefined
}>()

const emit = defineEmits<{
  exit: []
  create: []
  enter: [id: string]
  spawn: [id: string]
  duplicate: [id: string]
  delete: [id: string]
  'update-meta': [id: string, patch: { name?: string; en?: string; description?: string; color?: string }]
  'add-port': [id: string, direction: 'input' | 'output']
  'update-port': [
    id: string,
    direction: 'input' | 'output',
    key: string,
    patch: {
      key?: string
      label?: string
      type?: MathType
      defaultValue?: MaterialUniformValue
      previewSource?: AggregatePreviewSource
      description?: string
    },
  ]
  'remove-port': [id: string, direction: 'input' | 'output', key: string]
  'move-port': [id: string, direction: 'input' | 'output', key: string, delta: -1 | 1]
  'spawn-input-node': [portKey: string]
  'save-library': [id: string]
  'delete-library': [id: string]
  'export-json': [id: string]
  'import-json': [file: File]
  finish: []
}>()

const importInput = ref<HTMLInputElement>()
const showMetaSection = ref(true)
const showInputsSection = ref(true)
const showOutputsSection = ref(true)
const showProjectAggs = ref(true)
const showLibrary = ref(true)
const foldedPorts = ref<Set<string>>(new Set())
const foldedAggCards = ref<Set<string>>(new Set())

function portFoldId(direction: 'input' | 'output', key: string): string {
  return `${direction}:${key}`
}

function isPortFolded(direction: 'input' | 'output', key: string): boolean {
  return foldedPorts.value.has(portFoldId(direction, key))
}

function togglePortFold(direction: 'input' | 'output', key: string): void {
  const id = portFoldId(direction, key)
  const next = new Set(foldedPorts.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  foldedPorts.value = next
}

function aggCardFoldId(scope: 'doc' | 'lib', id: string): string {
  return `${scope}:${id}`
}

function isAggCardFolded(scope: 'doc' | 'lib', id: string): boolean {
  return foldedAggCards.value.has(aggCardFoldId(scope, id))
}

function toggleAggCardFold(scope: 'doc' | 'lib', id: string): void {
  const key = aggCardFoldId(scope, id)
  const next = new Set(foldedAggCards.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  foldedAggCards.value = next
}

const hasAnyExpandedInEdit = computed(() => {
  const agg = props.activeAggregate
  if (!agg) return false
  if (showMetaSection.value) return true
  if (showInputsSection.value && agg.inputs.some(p => !isPortFolded('input', p.key))) return true
  if (showOutputsSection.value && agg.outputs.some(p => !isPortFolded('output', p.key))) return true
  return false
})

function toggleCollapseAllEdit(): void {
  const agg = props.activeAggregate
  if (!agg) return
  if (hasAnyExpandedInEdit.value) {
    showMetaSection.value = false
    const next = new Set<string>()
    for (const p of agg.inputs) next.add(portFoldId('input', p.key))
    for (const p of agg.outputs) next.add(portFoldId('output', p.key))
    foldedPorts.value = next
  } else {
    showMetaSection.value = true
    showInputsSection.value = true
    showOutputsSection.value = true
    foldedPorts.value = new Set()
  }
}

function handleAddPort(direction: 'input' | 'output'): void {
  const agg = props.activeAggregate
  if (!agg) return
  if (direction === 'input') showInputsSection.value = true
  else showOutputsSection.value = true
  emit('add-port', agg.id, direction)
}

interface TypeGroup {
  readonly label: string
  readonly types: readonly MathType[]
}

const PORT_TYPE_GROUPS: readonly TypeGroup[] = [
  { label: '浮点标量与向量', types: ['scalar', 'uv', 'color', 'vec4'] },
  { label: '有符号整数', types: ['int', 'ivec2', 'ivec3', 'ivec4'] },
  { label: '无符号整数', types: ['uint', 'uvec2', 'uvec3', 'uvec4'] },
  { label: '布尔', types: ['bool', 'bvec2', 'bvec3', 'bvec4'] },
  { label: '浮点方阵', types: ['mat2', 'mat3', 'mat4'] },
]

const aggRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const agg of props.docAggregates) {
    const targetKind = aggregateKindOf(agg.id)
    let count = 0
    for (const n of props.nodes) {
      if (n.kind === targetKind) count++
    }
    counts.set(agg.id, count)
  }
  return counts
})

const inputRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of props.nodes) {
    if (n.kind === AGGREGATE_INPUT_KIND && typeof n.params.portKey === 'string' && n.params.portKey) {
      counts.set(n.params.portKey, (counts.get(n.params.portKey) ?? 0) + 1)
    }
  }
  return counts
})

const librarySavedIds = computed(() => new Set(props.libraryAggregates.map(a => a.id)))

const PORT_TYPE_SELECT_GROUPS: readonly StudioSelectGroup[] = PORT_TYPE_GROUPS.map(grp => ({
  label: grp.label,
  options: grp.types.map(t => ({
    value: t,
    label: portTypes[t].name,
    badge: portTypes[t].shader,
    dotColor: portTypes[t].color,
  })),
}))

function previewSourceOptionsForType(type: MathType): readonly StudioSelectOption[] {
  return previewSourcesForType(type).map(src => ({
    value: src.value,
    label: src.label,
  }))
}

function axisLabel(index: number): string {
  return 'XYZW'[index] ?? String(index + 1)
}

function portDefaultTip(port: AggregatePortDef, laneIndex?: number) {
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(port.type) : port.type
  const customDesc = port.description?.trim()
  return buildCustomPropertyTip({
    direction: '自定义输入',
    label: axis ? `${port.label} · ${axis}` : `${port.label} 默认值`,
    typeId,
    description: customDesc
      ? axis
        ? `${customDesc}（默认值的 ${axis} 分量）`
        : `${customDesc}（未连线时使用此默认值）`
      : axis
        ? `设置自定义输入端口「${port.label}」未连线时的 ${axis} 分量默认值`
        : `设置自定义输入端口「${port.label}」未连线时的默认传入值`,
  })
}

function blurOnEnter(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    const input = event.currentTarget
    if (input instanceof HTMLInputElement) input.blur()
  }
}

function commitMetaField(field: 'name' | 'en' | 'description', event: Event): void {
  const agg = props.activeAggregate
  const target = event.currentTarget
  if (!agg || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
  emit('update-meta', agg.id, { [field]: target.value })
  emit('finish')
}

function pickColor(color: string): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-meta', agg.id, { color })
  emit('finish')
}

function commitPortLabel(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const agg = props.activeAggregate
  const input = event.currentTarget
  if (!agg || !(input instanceof HTMLInputElement)) return
  const trimmed = input.value.trim()
  if (trimmed && trimmed !== port.label) {
    emit('update-port', agg.id, direction, port.key, { label: trimmed })
  } else {
    input.value = port.label
  }
  emit('finish')
}

function commitPortKey(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const agg = props.activeAggregate
  const input = event.currentTarget
  if (!agg || !(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeAggregatePortKey(input.value, port.key)
  if (cleaned !== port.key) {
    emit('update-port', agg.id, direction, port.key, { key: cleaned })
  } else if (input.value !== port.key) {
    input.value = port.key
  }
  emit('finish')
}

function changePortType(direction: 'input' | 'output', port: AggregatePortDef, nextType: string): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-port', agg.id, direction, port.key, { type: nextType as MathType })
  emit('finish')
}

function changePreviewSource(port: AggregatePortDef, nextSource: string): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-port', agg.id, 'input', port.key, {
    previewSource: nextSource as AggregatePreviewSource,
  })
  emit('finish')
}

function commitPortDescription(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const agg = props.activeAggregate
  const target = event.currentTarget
  if (!agg || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
  const next = target.value.trim().slice(0, 200)
  if (next !== (port.description ?? '')) {
    emit('update-port', agg.id, direction, port.key, { description: next })
  } else if (target.value !== (port.description ?? '')) {
    target.value = port.description ?? ''
  }
  emit('finish')
}

function editPortScalar(port: AggregatePortDef, next: number): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-port', agg.id, 'input', port.key, { defaultValue: next })
}

function togglePortBool(port: AggregatePortDef): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-port', agg.id, 'input', port.key, { defaultValue: !Boolean(port.defaultValue) })
  emit('finish')
}

function editPortLane(port: AggregatePortDef, index: number, nextLane: number): void {
  const agg = props.activeAggregate
  if (!agg) return
  const lanes = uniformValueToLanes(port.defaultValue, port.type)
  lanes[index] = nextLane
  emit('update-port', agg.id, 'input', port.key, { defaultValue: lanes })
}

function togglePortBoolLane(port: AggregatePortDef, index: number): void {
  const agg = props.activeAggregate
  if (!agg) return
  const lanes = uniformValueToLanes(port.defaultValue, port.type)
  lanes[index] = lanes[index] ? 0 : 1
  emit('update-port', agg.id, 'input', port.key, { defaultValue: lanes })
  emit('finish')
}

function commitPortMatrix(port: AggregatePortDef, next: number[]): void {
  const agg = props.activeAggregate
  if (!agg) return
  emit('update-port', agg.id, 'input', port.key, { defaultValue: next })
  emit('finish')
}

function rgbLanesToHex(lanes: readonly number[]): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round((Number.isFinite(v) ? v : 0) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${toByte(lanes[0] ?? 0)}${toByte(lanes[1] ?? 0)}${toByte(lanes[2] ?? 0)}`
}

function editPortColorSwatch(port: AggregatePortDef, event: Event): void {
  const agg = props.activeAggregate
  const input = event.currentTarget
  if (!agg || !(input instanceof HTMLInputElement)) return
  const hex = input.value.replace('#', '')
  if (hex.length !== 6) return
  const r = Number((parseInt(hex.slice(0, 2), 16) / 255).toFixed(4))
  const g = Number((parseInt(hex.slice(2, 4), 16) / 255).toFixed(4))
  const b = Number((parseInt(hex.slice(4, 6), 16) / 255).toFixed(4))
  emit('update-port', agg.id, 'input', port.key, { defaultValue: [r, g, b] })
}

function onImportFileChange(event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (file) emit('import-json', file)
  input.value = ''
}
</script>

<template>
  <section class="properties aggregate-panel">
    <!-- ═══ 模式 A：正在编辑单个聚合节点内部子图与端口接口 ═══ -->
    <template v-if="mode === 'aggregate' && activeAggregate">
      <div class="agg-active-head">
        <button
          v-if="canExit"
          v-tip="'返回上一级画布'"
          type="button"
          class="agg-back-btn"
          @click="emit('exit')"
        >
          <Icon name="arrow-left" :size="12" />
          <span>返回上级</span>
        </button>
        <span class="pure-pill">纯运算节点接口</span>
        <div class="agg-head-actions">
          <button
            v-tip="hasAnyExpandedInEdit ? '折叠基本信息和全部端口详情' : '展开基本信息和全部端口详情'"
            type="button"
            class="def-icon-btn"
            :aria-label="hasAnyExpandedInEdit ? '全部折叠' : '全部展开'"
            @click="toggleCollapseAllEdit"
          >
            <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !hasAnyExpandedInEdit }" />
          </button>
          <button
            v-tip="librarySavedIds.has(activeAggregate.id) ? '更新个人自定义节点库中的版本' : '保存到个人自定义节点库以便跨项目复用'"
            type="button"
            class="def-icon-btn"
            :class="{ saved: librarySavedIds.has(activeAggregate.id) }"
            aria-label="保存到个人自定义节点库"
            @click="emit('save-library', activeAggregate.id)"
          >
            <Icon name="bookmark" :size="12" />
          </button>
          <button
            v-tip="'导出独立自定义节点文件 (.starry.json)'"
            type="button"
            class="def-icon-btn"
            aria-label="导出自定义节点 JSON"
            @click="emit('export-json', activeAggregate.id)"
          >
            <Icon name="export" :size="12" />
          </button>
        </div>
      </div>

      <!-- 节点身份与主题色（可折叠） -->
      <div class="meta-card" :class="{ folded: !showMetaSection }">
        <button
          type="button"
          class="meta-card-toggle"
          :aria-expanded="showMetaSection"
          @click="showMetaSection = !showMetaSection"
        >
          <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !showMetaSection }" />
          <span class="type-dot" :style="{ background: activeAggregate.color ?? '#38bdf8' }" />
          <strong>基本信息</strong>
          <small v-if="!showMetaSection" class="meta-summary">{{ activeAggregate.name }}</small>
        </button>

        <template v-if="showMetaSection">
          <label class="def-field-row">
            <span>节点名称</span>
            <input
              type="text"
              class="def-text-input"
              :value="activeAggregate.name"
              maxlength="60"
              aria-label="自定义节点名称"
              @change="commitMetaField('name', $event)"
              @keydown="blurOnEnter"
            />
          </label>
          <label class="def-field-row">
            <span>英文标识</span>
            <input
              type="text"
              class="def-text-input mono"
              :value="activeAggregate.en ?? ''"
              placeholder="CustomNode"
              maxlength="40"
              spellcheck="false"
              aria-label="自定义节点英文标识"
              @change="commitMetaField('en', $event)"
              @keydown="blurOnEnter"
            />
          </label>
          <label class="def-field-col">
            <span>功能说明</span>
            <textarea
              class="def-textarea"
              rows="2"
              maxlength="240"
              placeholder="简述该纯运算自定义节点的输入输出用途…"
              :value="activeAggregate.description ?? ''"
              @change="commitMetaField('description', $event)"
            />
          </label>
          <div class="color-swatch-row">
            <span>主题色</span>
            <div class="swatch-pills">
              <button
                v-for="preset in AGGREGATE_COLOR_PRESETS"
                :key="preset"
                type="button"
                class="swatch-dot"
                :class="{ active: (activeAggregate.color ?? '') === preset }"
                :style="{ background: preset }"
                :aria-label="'选择颜色 ' + preset"
                @click="pickColor(preset)"
              />
            </div>
          </div>
        </template>
      </div>

      <!-- 1. 自定义输入端口列表（区块与每个端口卡片均可独立折叠） -->
      <div class="def-block">
        <div class="def-block-head">
          <button
            type="button"
            class="def-block-toggle"
            :aria-expanded="showInputsSection"
            @click="showInputsSection = !showInputsSection"
          >
            <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !showInputsSection }" />
            <Icon name="aggregateInput" :size="14" />
            <strong>自定义输入</strong>
            <span class="def-count">{{ activeAggregate.inputs.length }} 端口</span>
          </button>
          <button
            type="button"
            class="def-add-btn"
            :disabled="activeAggregate.inputs.length >= 16"
            @click="handleAddPort('input')"
          >
            <Icon name="plus" :size="12" />
            新增输入
          </button>
        </div>

        <template v-if="showInputsSection">
          <p v-if="activeAggregate.inputs.length === 0" class="empty-port-hint">
            暂无输入端口，点击「新增输入」声明端口后，即可在画布中添加「自定义输入」选择器节点引用。
          </p>

          <div v-else class="def-card-list">
            <div
              v-for="(port, idx) in activeAggregate.inputs"
              :key="port.key"
              class="def-card"
              :class="{ folded: isPortFolded('input', port.key) }"
            >
              <div class="def-card-top">
                <button
                  v-tip="isPortFolded('input', port.key) ? '展开输入端口配置' : '折叠输入端口配置'"
                  type="button"
                  class="card-fold-btn"
                  :aria-expanded="!isPortFolded('input', port.key)"
                  :aria-label="(isPortFolded('input', port.key) ? '展开' : '折叠') + port.label"
                  @click="togglePortFold('input', port.key)"
                >
                  <Icon
                    name="chevron"
                    :size="11"
                    class="sec-caret"
                    :class="{ folded: isPortFolded('input', port.key) }"
                  />
                </button>
                <span
                  v-tip="{ text: portTypes[port.type].name, badge: portTypes[port.type].shader, accent: portTypes[port.type].color }"
                  class="type-dot"
                  :style="{ background: portTypes[port.type].color }"
                />
                <input
                  type="text"
                  class="def-name-input"
                  :value="port.label"
                  maxlength="48"
                  aria-label="输入端口显示名"
                  placeholder="显示名"
                  @change="commitPortLabel('input', port, $event)"
                  @keydown="blurOnEnter"
                />
                <span class="ref-pill" :class="{ active: (inputRefCounts.get(port.key) ?? 0) > 0 }">
                  {{ inputRefCounts.get(port.key) ?? 0 }} 引用
                </span>
                <button
                  v-tip="'在画布中添加引用此输入端口的「自定义输入」节点'"
                  type="button"
                  class="def-icon-btn"
                  aria-label="添加此输入端口节点"
                  @click="emit('spawn-input-node', port.key)"
                >
                  <Icon name="plus" :size="11" />
                </button>
                <button
                  v-tip="'删除该输入端口'"
                  type="button"
                  class="def-icon-btn danger"
                  aria-label="删除输入端口"
                  @click="emit('remove-port', activeAggregate.id, 'input', port.key)"
                >
                  <Icon name="trash" :size="11" />
                </button>
              </div>

              <template v-if="!isPortFolded('input', port.key)">
                <div class="port-meta-grid">
                  <label class="def-mini-field">
                    <span>键名</span>
                    <input
                      type="text"
                      class="def-key-input"
                      :value="port.key"
                      maxlength="32"
                      spellcheck="false"
                      aria-label="输入端口标识符"
                      @change="commitPortKey('input', port, $event)"
                      @keydown="blurOnEnter"
                    />
                  </label>
                  <div class="def-mini-field">
                    <span>类型</span>
                    <StudioSelect
                      class="port-type-select"
                      :model-value="port.type"
                      :groups="PORT_TYPE_SELECT_GROUPS"
                      aria-label="输入端口类型"
                      align="right"
                      :menu-min-width="236"
                      :show-trigger-badge="false"
                      searchable
                      search-placeholder="搜索 WGSL 类型…"
                      @change="changePortType('input', port, $event)"
                    />
                  </div>
                </div>

                <!-- 悬停描述（悬停节点输入端口、内联选择器或属性栏参数时展示） -->
                <label class="def-field-col">
                  <span>悬停描述</span>
                  <textarea
                    class="def-textarea port-desc-textarea"
                    rows="2"
                    maxlength="200"
                    placeholder="鼠标悬停该输入端口或节点属性时展示的说明（选填）…"
                    :value="port.description ?? ''"
                    aria-label="输入端口悬停描述"
                    @change="commitPortDescription('input', port, $event)"
                  />
                </label>

            <!-- 默认值编辑器 -->
            <div class="def-value-area">
              <template v-if="port.type === 'bool'">
                <button
                  v-port-tip="portDefaultTip(port)"
                  type="button"
                  class="blender-prop-bar bool-bar def-bool-btn"
                  :class="{ active: Boolean(port.defaultValue) }"
                  :aria-pressed="Boolean(port.defaultValue)"
                  @click="togglePortBool(port)"
                >
                  <span class="bar-left"><span>默认值</span></span>
                  <span class="bar-value">{{ port.defaultValue ? 'true' : 'false' }}</span>
                </button>
              </template>

              <template v-else-if="isScalarType(port.type)">
                <div v-port-tip="portDefaultTip(port)" class="blender-prop-bar">
                  <ScrubNumberField
                    :value="typeof port.defaultValue === 'number' ? port.defaultValue : 0"
                    :label="port.label + ' 默认值'"
                    inline-label="默认值"
                    :value-type="port.type"
                    :step="port.type === 'scalar' ? 0.01 : 1"
                    soft-range
                    @change="editPortScalar(port, $event)"
                    @finish="emit('finish')"
                  />
                </div>
              </template>

              <template v-else-if="matrixSize(port.type)">
                <div v-port-tip="portDefaultTip(port)" class="blender-prop-bar">
                  <TupleField
                    :type="port.type as MatrixType"
                    :value="uniformValueToLanes(port.defaultValue, port.type)"
                    :label="port.label + ' 默认矩阵'"
                    inline-label="默认矩阵"
                    :description="`设置自定义输入端口「${port.label}」的默认方阵元素`"
                    @change="commitPortMatrix(port, $event)"
                  />
                </div>
              </template>

              <template v-else>
                <div v-port-tip="portDefaultTip(port)" class="def-vec-head">
                  <span>默认值</span>
                  <input
                    v-if="port.type === 'color'"
                    type="color"
                    class="def-color-swatch"
                    aria-label="拾取 RGB 颜色"
                    :value="rgbLanesToHex(uniformValueToLanes(port.defaultValue, port.type))"
                    @input="editPortColorSwatch(port, $event)"
                    @change="emit('finish')"
                  />
                </div>
                <div class="def-vec-grid">
                  <template v-for="(laneVal, laneIdx) in uniformValueToLanes(port.defaultValue, port.type)" :key="laneIdx">
                    <button
                      v-if="laneType(port.type as VectorType) === 'bool'"
                      v-port-tip="portDefaultTip(port, laneIdx)"
                      type="button"
                      class="blender-prop-bar bool-bar def-bool-lane"
                      :class="{ active: Boolean(laneVal) }"
                      :aria-pressed="Boolean(laneVal)"
                      @click="togglePortBoolLane(port, laneIdx)"
                    >
                      <span>{{ axisLabel(laneIdx) }}</span>
                      <strong>{{ laneVal ? 'T' : 'F' }}</strong>
                    </button>
                    <div v-else v-port-tip="portDefaultTip(port, laneIdx)" class="blender-prop-bar">
                      <ScrubNumberField
                        :value="laneVal"
                        :label="port.label + ' ' + axisLabel(laneIdx)"
                        :inline-label="axisLabel(laneIdx)"
                        :value-type="laneType(port.type)"
                        :step="laneType(port.type) === 'scalar' ? 0.01 : 1"
                        soft-range
                        @change="editPortLane(port, laneIdx, $event)"
                        @finish="emit('finish')"
                      />
                    </div>
                  </template>
                </div>
              </template>
            </div>

                <!-- 独立预览模拟测试源（仅用于自定义节点独立预览，不影响着色器调用时的纯运算行为） -->
                <div
                  v-if="previewSourcesForType(port.type).length > 1"
                  v-tip="'仅在独立编辑该自定义节点时用于驱动预览视窗，在着色器中调用时完全由外部连线或默认值决定'"
                  class="def-field-row preview-harness-row"
                >
                  <span>预览模拟</span>
                  <StudioSelect
                    class="preview-source-select"
                    :model-value="port.previewSource ?? 'default'"
                    :options="previewSourceOptionsForType(port.type)"
                    aria-label="独立预览模拟源"
                    align="right"
                    :menu-min-width="180"
                    @change="changePreviewSource(port, $event)"
                  />
                </div>

                <div v-if="activeAggregate.inputs.length > 1" class="port-order-row">
                  <button
                    type="button"
                    class="port-order-btn"
                    :disabled="idx === 0"
                    @click="emit('move-port', activeAggregate.id, 'input', port.key, -1)"
                  >
                    <Icon name="arrow-up" :size="11" />
                    <span>上移</span>
                  </button>
                  <button
                    type="button"
                    class="port-order-btn"
                    :disabled="idx === activeAggregate.inputs.length - 1"
                    @click="emit('move-port', activeAggregate.id, 'input', port.key, 1)"
                  >
                    <Icon name="arrow-down" :size="11" />
                    <span>下移</span>
                  </button>
                </div>
              </template>
            </div>
          </div>
        </template>
      </div>

      <!-- 2. 自定义输出端口列表（区块与每个端口卡片均可独立折叠，至少保留 1 个） -->
      <div class="def-block">
        <div class="def-block-head">
          <button
            type="button"
            class="def-block-toggle"
            :aria-expanded="showOutputsSection"
            @click="showOutputsSection = !showOutputsSection"
          >
            <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !showOutputsSection }" />
            <Icon name="aggregateOutput" :size="14" />
            <strong>自定义输出</strong>
            <span class="def-count">{{ activeAggregate.outputs.length }} 端口</span>
          </button>
          <button
            type="button"
            class="def-add-btn"
            :disabled="activeAggregate.outputs.length >= 16"
            @click="handleAddPort('output')"
          >
            <Icon name="plus" :size="12" />
            新增输出
          </button>
        </div>

        <div v-if="showOutputsSection" class="def-card-list">
          <div
            v-for="(port, idx) in activeAggregate.outputs"
            :key="port.key"
            class="def-card"
            :class="{ folded: isPortFolded('output', port.key) }"
          >
            <div class="def-card-top">
              <button
                v-tip="isPortFolded('output', port.key) ? '展开输出端口配置' : '折叠输出端口配置'"
                type="button"
                class="card-fold-btn"
                :aria-expanded="!isPortFolded('output', port.key)"
                :aria-label="(isPortFolded('output', port.key) ? '展开' : '折叠') + port.label"
                @click="togglePortFold('output', port.key)"
              >
                <Icon
                  name="chevron"
                  :size="11"
                  class="sec-caret"
                  :class="{ folded: isPortFolded('output', port.key) }"
                />
              </button>
              <span
                v-tip="{ text: portTypes[port.type].name, badge: portTypes[port.type].shader, accent: portTypes[port.type].color }"
                class="type-dot"
                :style="{ background: portTypes[port.type].color }"
              />
              <input
                type="text"
                class="def-name-input"
                :value="port.label"
                maxlength="48"
                aria-label="输出端口显示名"
                placeholder="显示名"
                @change="commitPortLabel('output', port, $event)"
                @keydown="blurOnEnter"
              />
              <span class="ref-pill">{{ portTypes[port.type].short }}</span>
              <button
                v-tip="activeAggregate.outputs.length <= 1 ? '至少保留一个输出端口' : '删除该输出端口'"
                type="button"
                class="def-icon-btn danger"
                :disabled="activeAggregate.outputs.length <= 1"
                aria-label="删除输出端口"
                @click="emit('remove-port', activeAggregate.id, 'output', port.key)"
              >
                <Icon name="trash" :size="11" />
              </button>
            </div>

            <template v-if="!isPortFolded('output', port.key)">
              <div class="port-meta-grid">
                <label class="def-mini-field">
                  <span>键名</span>
                  <input
                    type="text"
                    class="def-key-input"
                    :value="port.key"
                    maxlength="32"
                    spellcheck="false"
                    aria-label="输出端口标识符"
                    @change="commitPortKey('output', port, $event)"
                    @keydown="blurOnEnter"
                  />
                </label>
                <div class="def-mini-field">
                  <span>类型</span>
                  <StudioSelect
                    class="port-type-select"
                    :model-value="port.type"
                    :groups="PORT_TYPE_SELECT_GROUPS"
                    aria-label="输出端口类型"
                    align="right"
                    :menu-min-width="236"
                    :show-trigger-badge="false"
                    searchable
                    search-placeholder="搜索 WGSL 类型…"
                    @change="changePortType('output', port, $event)"
                  />
                </div>
              </div>

              <!-- 悬停描述（悬停自定义输出锚点或外部自定义节点输出端口时展示） -->
              <label class="def-field-col">
                <span>悬停描述</span>
                <textarea
                  class="def-textarea port-desc-textarea"
                  rows="2"
                  maxlength="200"
                  placeholder="鼠标悬停该输出端口时展示的说明（选填）…"
                  :value="port.description ?? ''"
                  aria-label="输出端口悬停描述"
                  @change="commitPortDescription('output', port, $event)"
                />
              </label>

              <div v-if="activeAggregate.outputs.length > 1" class="port-order-row">
                <button
                  type="button"
                  class="port-order-btn"
                  :disabled="idx === 0"
                  @click="emit('move-port', activeAggregate.id, 'output', port.key, -1)"
                >
                  <Icon name="arrow-up" :size="11" />
                  <span>上移</span>
                </button>
                <button
                  type="button"
                  class="port-order-btn"
                  :disabled="idx === activeAggregate.outputs.length - 1"
                  @click="emit('move-port', activeAggregate.id, 'output', port.key, 1)"
                >
                  <Icon name="arrow-down" :size="11" />
                  <span>下移</span>
                </button>
              </div>
            </template>
          </div>
        </div>
      </div>
    </template>

    <!-- ═══ 模式 B：着色器模式下管理项目自定义节点与个人自定义节点库 ═══ -->
    <template v-else>
      <p class="schema-intro">
        自定义节点仅包含无外部依赖的纯运算子图，通过专属 <code>自定义输入 / 自定义输出</code> 暴露端口，可在任意着色器中复用。
      </p>

      <div class="agg-toolbar">
        <button type="button" class="agg-primary-btn" @click="emit('create')">
          <Icon name="plus" :size="13" />
          <span>新建自定义节点</span>
        </button>
        <button
          v-tip="'从本地导入 .starry.json 自定义节点文件'"
          type="button"
          class="agg-secondary-btn"
          @click="importInput?.click()"
        >
          <Icon name="import" :size="13" />
          <span>导入</span>
        </button>
        <input
          ref="importInput"
          hidden
          type="file"
          accept=".json,application/json"
          @change="onImportFileChange"
        />
      </div>

      <!-- 当前项目中的自定义节点（区块与卡片均可折叠） -->
      <div class="def-block">
        <div class="def-block-head">
          <button
            type="button"
            class="def-block-toggle"
            :aria-expanded="showProjectAggs"
            @click="showProjectAggs = !showProjectAggs"
          >
            <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !showProjectAggs }" />
            <Icon name="aggregate" :size="14" />
            <strong>当前项目自定义节点</strong>
            <span class="def-count">{{ docAggregates.length }} 个</span>
          </button>
        </div>

        <template v-if="showProjectAggs">
          <p v-if="docAggregates.length === 0" class="empty-port-hint">
            当前项目尚未定义自定义节点；点击上方「新建自定义节点」或从下方个人库添加。
          </p>

          <div v-else class="def-card-list">
            <div
              v-for="agg in docAggregates"
              :key="agg.id"
              class="def-card agg-item-card"
              :class="{ folded: isAggCardFolded('doc', agg.id) }"
            >
              <button
                type="button"
                class="agg-item-head agg-item-head-btn"
                :aria-expanded="!isAggCardFolded('doc', agg.id)"
                @click="toggleAggCardFold('doc', agg.id)"
              >
                <Icon
                  name="chevron"
                  :size="11"
                  class="sec-caret"
                  :class="{ folded: isAggCardFolded('doc', agg.id) }"
                />
                <span class="agg-color-bar" :style="{ background: agg.color ?? '#38bdf8' }" />
                <div class="agg-item-titles">
                  <strong>{{ agg.name }}</strong>
                  <small>{{ agg.inputs.length }} 入 · {{ agg.outputs.length }} 出</small>
                </div>
                <span class="ref-pill" :class="{ active: (aggRefCounts.get(agg.id) ?? 0) > 0 }">
                  {{ aggRefCounts.get(agg.id) ?? 0 }} 引用
                </span>
              </button>

              <template v-if="!isAggCardFolded('doc', agg.id)">
                <p v-if="agg.description" class="agg-item-desc">{{ agg.description }}</p>

                <div class="agg-item-actions">
                  <button
                    v-tip="'添加到当前画布'"
                    type="button"
                    class="agg-mini-btn primary"
                    @click="emit('spawn', agg.id)"
                  >
                    <Icon name="plus" :size="11" />
                    <span>添加</span>
                  </button>
                  <button
                    v-tip="'进入内部纯运算子图编辑'"
                    type="button"
                    class="agg-mini-btn"
                    @click="emit('enter', agg.id)"
                  >
                    <Icon name="edit" :size="11" />
                    <span>编辑</span>
                  </button>
                  <button
                    v-tip="librarySavedIds.has(agg.id) ? '同步更新至个人自定义节点库' : '存入个人自定义节点库'"
                    type="button"
                    class="def-icon-btn"
                    :class="{ saved: librarySavedIds.has(agg.id) }"
                    aria-label="存入个人自定义节点库"
                    @click="emit('save-library', agg.id)"
                  >
                    <Icon name="bookmark" :size="11" />
                  </button>
                  <button
                    v-tip="'复制自定义节点'"
                    type="button"
                    class="def-icon-btn"
                    aria-label="复制自定义节点"
                    @click="emit('duplicate', agg.id)"
                  >
                    <Icon name="copy" :size="11" />
                  </button>
                  <button
                    v-tip="'导出自定义节点 (.starry.json)'"
                    type="button"
                    class="def-icon-btn"
                    aria-label="导出自定义节点"
                    @click="emit('export-json', agg.id)"
                  >
                    <Icon name="export" :size="11" />
                  </button>
                  <button
                    v-if="agg.id !== rootAggregateId"
                    v-tip="'从当前项目删除'"
                    type="button"
                    class="def-icon-btn danger"
                    aria-label="删除自定义节点"
                    @click="emit('delete', agg.id)"
                  >
                    <Icon name="trash" :size="11" />
                  </button>
                </div>
              </template>
            </div>
          </div>
        </template>
      </div>

      <!-- 浏览器个人自定义节点库（跨项目持久化，区块与卡片均可折叠） -->
      <div class="def-block">
        <button
          type="button"
          class="builtin-toggle"
          :aria-expanded="showLibrary"
          @click="showLibrary = !showLibrary"
        >
          <Icon name="chevron" :size="12" class="builtin-caret" :class="{ folded: !showLibrary }" />
          <span>个人自定义节点库（本地复用）</span>
          <small>{{ libraryAggregates.length }} 项</small>
        </button>

        <template v-if="showLibrary">
          <p v-if="libraryAggregates.length === 0" class="empty-port-hint">
            暂无已收藏自定义节点；点击任意自定义节点的书签图标即可保存到本地跨项目复用。
          </p>
          <div v-else class="def-card-list">
            <div
              v-for="agg in libraryAggregates"
              :key="'lib-' + agg.id"
              class="def-card agg-item-card"
              :class="{ folded: isAggCardFolded('lib', agg.id) }"
            >
              <button
                type="button"
                class="agg-item-head agg-item-head-btn"
                :aria-expanded="!isAggCardFolded('lib', agg.id)"
                @click="toggleAggCardFold('lib', agg.id)"
              >
                <Icon
                  name="chevron"
                  :size="11"
                  class="sec-caret"
                  :class="{ folded: isAggCardFolded('lib', agg.id) }"
                />
                <span class="agg-color-bar" :style="{ background: agg.color ?? '#38bdf8' }" />
                <div class="agg-item-titles">
                  <strong>{{ agg.name }}</strong>
                  <small>{{ agg.inputs.length }} 入 · {{ agg.outputs.length }} 出</small>
                </div>
              </button>
              <template v-if="!isAggCardFolded('lib', agg.id)">
                <p v-if="agg.description" class="agg-item-desc">{{ agg.description }}</p>
                <div class="agg-item-actions">
                  <button
                    v-tip="'导入并添加到当前画布'"
                    type="button"
                    class="agg-mini-btn primary"
                    @click="emit('spawn', agg.id)"
                  >
                    <Icon name="plus" :size="11" />
                    <span>使用</span>
                  </button>
                  <button
                    v-tip="'引入当前项目并进入编辑'"
                    type="button"
                    class="agg-mini-btn"
                    @click="emit('enter', agg.id)"
                  >
                    <Icon name="edit" :size="11" />
                    <span>编辑</span>
                  </button>
                  <button
                    v-tip="'从个人自定义节点库移除（不影响已引用的项目副本）'"
                    type="button"
                    class="def-icon-btn danger"
                    aria-label="从个人自定义节点库移除"
                    @click="emit('delete-library', agg.id)"
                  >
                    <Icon name="trash" :size="11" />
                  </button>
                </div>
              </template>
            </div>
          </div>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.schema-intro {
  margin-top: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-2);
}
.schema-intro code {
  padding: 1px 5px;
  border-radius: 3px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--accent-strong);
  font: 10.5px var(--mono);
}
.agg-active-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}
.agg-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-1);
  font-size: 11px;
  font-weight: 560;
}
.agg-back-btn:hover {
  border-color: var(--accent-border);
  background: var(--accent-bg);
}
.pure-pill {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.34);
  color: #8ce4ff;
  font: 600 10px/1.3 var(--mono);
}
.agg-head-actions {
  margin-left: auto;
  display: inline-flex;
  gap: 4px;
}
.meta-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--border);
}
.def-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.def-field-row span,
.def-field-col span,
.color-swatch-row span {
  font-size: 11px;
  color: var(--text-2);
  flex-shrink: 0;
}
.def-field-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.def-text-input,
.def-key-input {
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
.def-text-input.mono,
.def-key-input {
  font: 11px var(--mono);
}
.def-textarea {
  width: 100%;
  padding: 5px 7px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #070a10;
  color: var(--text-1);
  font-size: 11px;
  line-height: 1.45;
  resize: vertical;
}
.def-text-input:focus,
.def-key-input:focus,
.def-textarea:focus,
.def-name-input:focus {
  outline: none;
  border-color: var(--accent);
}
.color-swatch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.swatch-pills {
  display: flex;
  align-items: center;
  gap: 5px;
}
.swatch-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
  cursor: pointer;
}
.swatch-dot.active {
  border-color: #ffffff;
  box-shadow: 0 0 0 1px rgba(56, 232, 255, 0.7);
}
.agg-toolbar {
  display: flex;
  gap: 6px;
  margin-top: 9px;
}
.agg-primary-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  border-radius: var(--radius-xs);
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.36);
  color: #dcf9ff;
  font-size: 11.5px;
  font-weight: 600;
}
.agg-primary-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.agg-secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11.5px;
}
.agg-secondary-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-1);
}
.def-block {
  margin-top: 13px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.def-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.def-block-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-1);
  font-size: 12px;
}
.def-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 10px var(--mono);
}
.def-add-btn {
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
.def-add-btn:hover:enabled {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.def-add-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.empty-port-hint {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}
.def-card-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 9px;
}
.def-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--border);
}
.def-card-top {
  display: flex;
  align-items: center;
  gap: 5px;
}
.type-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.def-name-input {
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
.port-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
  gap: 6px;
}
.def-mini-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.def-mini-field span {
  font-size: 10px;
  color: var(--text-3);
}
.port-type-select {
  width: 100%;
}
.preview-source-select {
  flex: 1;
  min-width: 0;
}
.preview-harness-row {
  padding-top: 4px;
  border-top: 1px dashed rgba(148, 174, 214, 0.14);
}
.def-icon-btn {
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
.def-icon-btn:hover:enabled {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.def-icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.def-icon-btn.saved {
  color: #fbbf24;
  border-color: rgba(251, 191, 36, 0.4);
  background: rgba(251, 191, 36, 0.1);
}
.def-icon-btn.danger:hover:enabled {
  background: rgba(255, 107, 125, 0.18);
  border-color: rgba(255, 107, 125, 0.44);
  color: #ffd8df;
}
.def-value-area {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.def-bool-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 25px;
  padding: 0 9px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #141c2c;
  color: var(--text-2);
}
.def-bool-btn.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.def-vec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-2);
}
.def-color-swatch {
  width: 24px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 3px;
  background: transparent;
  cursor: pointer;
}
.def-vec-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
}
.def-bool-lane {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #141c2c;
  color: var(--text-2);
  font: 11px var(--mono);
}
.def-bool-lane.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.agg-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.agg-color-bar {
  width: 4px;
  height: 26px;
  border-radius: 2px;
  flex-shrink: 0;
}
.agg-item-titles {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.agg-item-titles strong {
  font-size: 12px;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agg-item-titles small {
  font: 10px var(--mono);
  color: var(--text-3);
}
.agg-item-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-2);
}
.agg-item-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.agg-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
}
.agg-mini-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-1);
}
.agg-mini-btn.primary {
  background: var(--accent-bg);
  border-color: rgba(56, 232, 255, 0.3);
  color: #d6f9ff;
}
.agg-mini-btn.primary:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.ref-pill {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(148, 174, 214, 0.07);
  color: var(--text-3);
  font: 10px var(--mono);
}
.ref-pill.active {
  background: var(--accent-bg);
  color: var(--accent);
}
.builtin-toggle {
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
.builtin-toggle:hover {
  background: var(--surface);
  color: var(--text-1);
}
.builtin-toggle small {
  margin-left: auto;
  color: var(--text-3);
  font: 10px var(--mono);
}
.builtin-caret {
  transition: transform 0.14s ease;
}
.builtin-caret.folded {
  transform: rotate(-90deg);
}
.sec-caret {
  flex-shrink: 0;
  color: var(--text-3);
  transition: transform 0.14s ease;
}
.sec-caret.folded {
  transform: rotate(-90deg);
}
.meta-card.folded {
  padding: 6px 10px;
}
.meta-card-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text-1);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}
.meta-card-toggle:hover .sec-caret {
  color: var(--text-1);
}
.meta-summary {
  margin-left: auto;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 11px;
}
.def-block-toggle {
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
.def-block-toggle:hover {
  background: rgba(148, 174, 214, 0.08);
}
.def-block-toggle:hover .sec-caret {
  color: var(--text-1);
}
.def-card.folded {
  padding: 6px 8px;
}
.card-fold-btn {
  width: 18px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  flex-shrink: 0;
  cursor: pointer;
}
.card-fold-btn:hover {
  background: rgba(148, 174, 214, 0.1);
  color: var(--text-1);
}
.port-desc-textarea {
  min-height: 40px;
}
.port-order-row {
  display: flex;
  justify-content: flex-end;
  gap: 5px;
  padding-top: 4px;
  border-top: 1px dashed rgba(148, 174, 214, 0.12);
}
.port-order-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 10.5px;
}
.port-order-btn:hover:enabled {
  background: var(--accent-bg);
  border-color: var(--accent-border);
  color: #ffffff;
}
.port-order-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.agg-item-head-btn {
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.agg-item-head-btn:hover .sec-caret {
  color: var(--text-1);
}
</style>
