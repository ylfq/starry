<script setup lang="ts">
/**
 * 自定义聚合节点内部接口编辑器（模式 A）。
 * 负责编辑当前钻取的聚合节点基本信息（名称、英文标识、功能说明、主题色），
 * 以及双向同步的 19 种 WGSL 自定义输入/输出端口、默认值与独立预览模拟源。
 */

import { computed, ref } from 'vue'
import {
  AGGREGATE_COLOR_PRESETS,
  AGGREGATE_INPUT_KIND,
  previewSourcesForType,
  sanitizeAggregatePortKey,
  type AggregateNodeDef,
  type AggregatePortDef,
  type AggregatePreviewSource,
  type MaterialUniformValue,
} from '../../graph'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import { portTypes, WGSL_ALL_TYPE_SELECT_GROUPS } from '../../adapters/PortTypes'
import { MAX_AGGREGATE_PORTS } from '../../editor/document/DocumentLimits'
import { useEditorContext } from '../../editor/state/editorContext'
import { axisLabel, blurOnEnter } from '../../editor/utils/ui'
import { laneType, type MathType } from '../../math'
import Icon from '../common/Icon.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import TypedValueEditor from '../common/TypedValueEditor.vue'

const props = defineProps<{
  aggregate: AggregateNodeDef
}>()

const { editor, actions } = useEditorContext()

// ==================== 折叠状态与端口引用统计 ====================

const showMetaSection = ref(true)
const showInputsSection = ref(true)
const showOutputsSection = ref(true)
const foldedPorts = ref<Set<string>>(new Set())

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

const hasAnyExpandedInEdit = computed(() => {
  const agg = props.aggregate
  if (showMetaSection.value) return true
  if (showInputsSection.value && agg.inputs.some(p => !isPortFolded('input', p.key))) return true
  if (showOutputsSection.value && agg.outputs.some(p => !isPortFolded('output', p.key))) return true
  return false
})

function toggleCollapseAllEdit(): void {
  const agg = props.aggregate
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

const inputRefCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const n of editor.graph.value.nodes) {
    if (n.kind === AGGREGATE_INPUT_KIND && typeof n.params.portKey === 'string' && n.params.portKey) {
      counts.set(n.params.portKey, (counts.get(n.params.portKey) ?? 0) + 1)
    }
  }
  return counts
})

const librarySavedIds = computed(() => new Set(editor.libraryAggregates.value.map(a => a.id)))

function previewSourceOptionsForType(type: MathType): readonly StudioSelectOption[] {
  return previewSourcesForType(type).map(src => ({
    value: src.value,
    label: src.label,
  }))
}

function portDefaultTip(port: AggregatePortDef, laneIndex?: number) {
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(port.type) : port.type
  const customDesc = port.description?.trim()
  return buildCustomPropertyTip({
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

// ==================== 元数据与输入/输出端口编辑提交 ====================

function handleAddPort(direction: 'input' | 'output'): void {
  if (direction === 'input') showInputsSection.value = true
  else showOutputsSection.value = true
  editor.addAggregatePort(props.aggregate.id, direction)
}

function commitMetaField(field: 'name' | 'en' | 'description', event: Event): void {
  const target = event.currentTarget
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
  editor.updateAggregateMeta(props.aggregate.id, { [field]: target.value })
  editor.endTransaction()
}

function pickColor(color: string): void {
  editor.updateAggregateMeta(props.aggregate.id, { color })
  editor.endTransaction()
}

function commitPortLabel(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const trimmed = input.value.trim()
  if (trimmed && trimmed !== port.label) {
    editor.updateAggregatePort(props.aggregate.id, direction, port.key, { label: trimmed })
  } else {
    input.value = port.label
  }
  editor.endTransaction()
}

function commitPortKey(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const cleaned = sanitizeAggregatePortKey(input.value, port.key)
  if (cleaned !== port.key) {
    editor.updateAggregatePort(props.aggregate.id, direction, port.key, { key: cleaned })
  } else if (input.value !== port.key) {
    input.value = port.key
  }
  editor.endTransaction()
}

function changePortType(direction: 'input' | 'output', port: AggregatePortDef, nextType: string): void {
  editor.updateAggregatePort(props.aggregate.id, direction, port.key, { type: nextType as MathType })
  editor.endTransaction()
}

function changePreviewSource(port: AggregatePortDef, nextSource: string): void {
  editor.updateAggregatePort(props.aggregate.id, 'input', port.key, {
    previewSource: nextSource as AggregatePreviewSource,
  })
  editor.endTransaction()
}

function commitPortDescription(direction: 'input' | 'output', port: AggregatePortDef, event: Event): void {
  const target = event.currentTarget
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
  const next = target.value.trim().slice(0, 200)
  if (next !== (port.description ?? '')) {
    editor.updateAggregatePort(props.aggregate.id, direction, port.key, { description: next })
  } else if (target.value !== (port.description ?? '')) {
    target.value = port.description ?? ''
  }
  editor.endTransaction()
}

function editPortDefaultValue(port: AggregatePortDef, next: MaterialUniformValue): void {
  editor.updateAggregatePort(props.aggregate.id, 'input', port.key, { defaultValue: next })
}
</script>

<template>
  <div class="agg-active-head">
    <button
      v-if="editor.canExitAggregate.value"
      v-tip="'返回上一级画布'"
      type="button"
      class="agg-back-btn"
      @click="actions.exitAggregate()"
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
        v-tip="librarySavedIds.has(aggregate.id) ? '更新个人自定义节点库中的版本' : '保存到个人自定义节点库以便跨项目复用'"
        type="button"
        class="def-icon-btn"
        :class="{ saved: librarySavedIds.has(aggregate.id) }"
        aria-label="保存到个人自定义节点库"
        @click="actions.saveAggregateToLibrary(aggregate.id)"
      >
        <Icon name="bookmark" :size="12" />
      </button>
      <button
        v-tip="'导出独立自定义节点文件 (.starry.json)'"
        type="button"
        class="def-icon-btn"
        aria-label="导出自定义节点 JSON"
        @click="actions.exportAggregateJson(aggregate.id)"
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
      <span class="type-dot" :style="{ background: aggregate.color ?? '#38bdf8' }" />
      <strong>基本信息</strong>
      <small v-if="!showMetaSection" class="meta-summary">{{ aggregate.name }}</small>
    </button>

    <template v-if="showMetaSection">
      <label class="def-field-row">
        <span>节点名称</span>
        <input
          type="text"
          class="def-text-input"
          :value="aggregate.name"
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
          :value="aggregate.en ?? ''"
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
          :value="aggregate.description ?? ''"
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
            :class="{ active: (aggregate.color ?? '') === preset }"
            :style="{ background: preset }"
            :aria-label="'选择颜色 ' + preset"
            @click="pickColor(preset)"
          />
        </div>
      </div>
    </template>
  </div>

  <!-- 1. 自定义输入端口列表 -->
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
        <span class="def-count">{{ aggregate.inputs.length }} 端口</span>
      </button>
      <button
        type="button"
        class="def-add-btn"
        :disabled="aggregate.inputs.length >= MAX_AGGREGATE_PORTS"
        @click="handleAddPort('input')"
      >
        <Icon name="plus" :size="12" />
        新增输入
      </button>
    </div>

    <template v-if="showInputsSection">
      <p v-if="aggregate.inputs.length === 0" class="empty-port-hint">
        暂无输入端口，点击「新增输入」声明端口后，即可在画布中添加「自定义输入」选择器节点引用。
      </p>

      <div v-else class="def-card-list">
        <div
          v-for="(port, idx) in aggregate.inputs"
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
              @click="actions.spawnAggregateInputNode(port.key)"
            >
              <Icon name="plus" :size="11" />
            </button>
            <button
              v-tip="'删除该输入端口'"
              type="button"
              class="def-icon-btn danger"
              aria-label="删除输入端口"
              @click="editor.removeAggregatePort(aggregate.id, 'input', port.key)"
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
                  :groups="WGSL_ALL_TYPE_SELECT_GROUPS"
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

            <TypedValueEditor
              :type="port.type"
              :value="port.defaultValue"
              :label="port.label"
              :matrix-description="`设置自定义输入端口「${port.label}」的默认方阵元素`"
              :tip-of="laneIdx => portDefaultTip(port, laneIdx)"
              @change="editPortDefaultValue(port, $event)"
              @finish="editor.endTransaction()"
            />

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

            <div v-if="aggregate.inputs.length > 1" class="port-order-row">
              <button
                type="button"
                class="port-order-btn"
                :disabled="idx === 0"
                @click="editor.moveAggregatePort(aggregate.id, 'input', port.key, -1)"
              >
                <Icon name="arrow-up" :size="11" />
                <span>上移</span>
              </button>
              <button
                type="button"
                class="port-order-btn"
                :disabled="idx === aggregate.inputs.length - 1"
                @click="editor.moveAggregatePort(aggregate.id, 'input', port.key, 1)"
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

  <!-- 2. 自定义输出端口列表（至少保留 1 个） -->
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
        <span class="def-count">{{ aggregate.outputs.length }} 端口</span>
      </button>
      <button
        type="button"
        class="def-add-btn"
        :disabled="aggregate.outputs.length >= MAX_AGGREGATE_PORTS"
        @click="handleAddPort('output')"
      >
        <Icon name="plus" :size="12" />
        新增输出
      </button>
    </div>

    <div v-if="showOutputsSection" class="def-card-list">
      <div
        v-for="(port, idx) in aggregate.outputs"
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
            v-tip="aggregate.outputs.length <= 1 ? '至少保留一个输出端口' : '删除该输出端口'"
            type="button"
            class="def-icon-btn danger"
            :disabled="aggregate.outputs.length <= 1"
            aria-label="删除输出端口"
            @click="editor.removeAggregatePort(aggregate.id, 'output', port.key)"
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
                :groups="WGSL_ALL_TYPE_SELECT_GROUPS"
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

          <div v-if="aggregate.outputs.length > 1" class="port-order-row">
            <button
              type="button"
              class="port-order-btn"
              :disabled="idx === 0"
              @click="editor.moveAggregatePort(aggregate.id, 'output', port.key, -1)"
            >
              <Icon name="arrow-up" :size="11" />
              <span>上移</span>
            </button>
            <button
              type="button"
              class="port-order-btn"
              :disabled="idx === aggregate.outputs.length - 1"
              @click="editor.moveAggregatePort(aggregate.id, 'output', port.key, 1)"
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

<style scoped>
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
</style>
