<script setup lang="ts">
/**
 * 画布节点卡片内联参数控件组件。
 * 根据参数类型与连线驱动态，在节点行内渲染只读实时值、颜色选择器、元组编辑按钮、
 * 预定义材质绑定下拉或可拖拽数值条，并阻止指针/键盘事件向画布容器冒泡，避免调参误触节点拖拽。
 */

import { computed } from 'vue'
import {
  nodeLabel,
  resolveEnumControlStyle,
  type AggregatePortDef,
  type GNode,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type Param,
  type ParamValue,
} from '../../graph'
import { drivenRangeFill, drivenRangeText, type DrivenParamState } from '../../editor/inspector/DrivenValues'
import { portTypes } from '../../adapters/PortTypes'
import MaterialDefSelect from '../inspector/MaterialDefSelect.vue'
import ScrubNumberField from '../common/ScrubNumberField.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import TupleField from '../common/TupleField.vue'

const props = defineProps<{
  node: GNode
  param: Param
  label?: string
  drivenState?: DrivenParamState | undefined
  materialUniforms?: readonly MaterialUniformDef[] | undefined
  materialAttributes?: readonly MaterialAttributeDef[] | undefined
  aggregateInputs?: readonly AggregatePortDef[] | undefined
}>()

const emit = defineEmits<{
  change: [value: ParamValue]
  finish: []
}>()

const displayLabel = computed(() => props.label ?? props.param.label)
const name = computed(() => nodeLabel(props.node) + ' · ' + displayLabel.value)
const current = computed(() => props.node.params[props.param.key])
const driven = computed(() => props.drivenState !== undefined)
const drivenFill = computed(() =>
  props.param.type === 'range' ? drivenRangeFill(props.param, props.drivenState) : null,
)

function commitColor(event: Event): void {
  if (!(event.currentTarget instanceof HTMLInputElement)) return
  const value = event.currentTarget.value
  if (!driven.value && /^#[0-9a-f]{6}$/i.test(value) && value !== current.value) emit('change', value)
}

// 结束一次编辑事务；颜色选择器连续触发 input，仅在最终 change 时提交历史边界
function finishColor(event: Event): void {
  commitColor(event)
  emit('finish')
}

function commitNumber(value: number): void {
  if (driven.value) return
  if (!Object.is(value, current.value)) emit('change', value)
}

function commitTuple(value: number[]): void {
  if (driven.value) return
  emit('change', value)
  emit('finish')
}

const isMaterialRefParam = computed(
  () => (props.node.kind === 'uniform' || props.node.kind === 'attribute') && props.param.key === 'refId',
)

const customUniformOptions = computed(() => props.materialUniforms ?? [])
const customAttributeOptions = computed(() => props.materialAttributes ?? [])

const selectedMaterialDef = computed(() => {
  const refId = typeof current.value === 'string' ? current.value : ''
  if (!refId) return undefined
  return props.node.kind === 'uniform'
    ? customUniformOptions.value.find(u => u.id === refId)
    : props.node.kind === 'attribute'
      ? customAttributeOptions.value.find(a => a.id === refId)
      : undefined
})

function commitMaterialRef(refId: string): void {
  emit('change', refId)
  emit('finish')
}

const isAggregateInputRefParam = computed(
  () => props.node.kind === 'aggregateInput' && props.param.key === 'portKey',
)

const aggregateInputOptions = computed(() => props.aggregateInputs ?? [])

const selectedAggregateInput = computed(() => {
  const portKey = typeof current.value === 'string' ? current.value : ''
  if (!portKey) return undefined
  return aggregateInputOptions.value.find(p => p.key === portKey)
})

const aggregateInputSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  aggregateInputOptions.value.map(p => ({
    value: p.key,
    label: p.label,
    badge: portTypes[p.type].short,
    description: p.description?.trim() || p.key,
    dotColor: portTypes[p.type].color,
  })),
)

function commitAggregateInputRef(portKey: string): void {
  emit('change', portKey)
  emit('finish')
}

const enumSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  props.param.type === 'enum'
    ? props.param.options.map(opt => ({
        value: opt.value,
        label: opt.label,
      }))
    : [],
)

/** 按参数显式配置的 `inlineStyle` / `control` / `segmented` 决定卡片行内渲染为横向菜单还是下拉选择。 */
const useInlineSegmentedEnum = computed(
  () => props.param.type === 'enum' && resolveEnumControlStyle(props.param, 'inline') === 'segmented',
)

function commitEnum(nextVal: string): void {
  if (String(current.value ?? '') === nextVal) return
  emit('change', nextVal)
  emit('finish')
}

function commitBoolean(): void {
  emit('change', !Boolean(current.value))
  emit('finish')
}
</script>

<template>
  <span
    class="node-param-field"
    :class="{ driven, swatch: param.type === 'color' }"
    @pointerdown.stop
    @mousedown.stop
    @click.stop
    @dblclick.stop
    @wheel.stop
    @keydown.stop
    @keyup.stop
  >
    <template v-if="drivenState">
      <TupleField
        v-if="param.type === 'tuple' && drivenState.kind === 'tuple'"
        :type="param.valueType"
        :value="drivenState.value"
        :label="name"
        :inline-label="displayLabel"
        readonly
      />
      <span
        v-else-if="param.type === 'color' && drivenState.kind === 'color'"
        class="blender-color-bar driven"
        :aria-label="name + '当前颜色 ' + drivenState.hex"
      >
        <span class="bar-left">
          <span>{{ displayLabel }}</span>
        </span>
        <span class="color-swatch-readonly"><i :style="{ background: drivenState.hex }" /></span>
      </span>
      <span
        v-else
        class="blender-driven-bar"
        :class="{ filled: drivenFill !== null, spatial: drivenState.kind === 'spatial' }"
        :style="drivenFill !== null ? { '--fill': drivenFill } : undefined"
        :aria-label="name + '（连线驱动）'"
      >
        <span class="bar-left">
          <span>{{ displayLabel }}</span>
        </span>
        <span class="bar-value">{{ drivenRangeText(drivenState) }}</span>
      </span>
    </template>

    <template v-else-if="isMaterialRefParam">
      <MaterialDefSelect
        class="inline-def-select"
        :kind="node.kind === 'uniform' ? 'uniform' : 'attribute'"
        :model-value="selectedMaterialDef ? selectedMaterialDef.id : ''"
        :custom-uniforms="customUniformOptions"
        :custom-attributes="customAttributeOptions"
        :aria-label="name"
        compact
        @change="commitMaterialRef"
      />
    </template>

    <template v-else-if="isAggregateInputRefParam">
      <StudioSelect
        class="inline-def-select"
        :model-value="selectedAggregateInput ? selectedAggregateInput.key : ''"
        :options="aggregateInputSelectOptions"
        placeholder="选择输入端口"
        :aria-label="name"
        size="xs"
        :warning="!selectedAggregateInput"
        :menu-min-width="220"
        :searchable="aggregateInputSelectOptions.length > 6"
        search-placeholder="搜索输入端口…"
        @change="commitAggregateInputRef"
      />
    </template>

    <template v-else-if="param.type === 'enum'">
      <span v-if="useInlineSegmentedEnum" class="inline-enum-seg" role="group" :aria-label="name">
        <span class="inline-enum-label">{{ displayLabel }}</span>
        <span class="inline-seg-pills">
          <button
            v-for="opt in param.options"
            :key="opt.value"
            type="button"
            :title="opt.label"
            :class="{ active: String(current) === opt.value }"
            :aria-pressed="String(current) === opt.value"
            @click="commitEnum(opt.value)"
          >
            {{ opt.label }}
          </button>
        </span>
      </span>
      <span v-else class="inline-enum-select">
        <span class="inline-enum-label">{{ displayLabel }}</span>
        <StudioSelect
          class="inline-enum-trigger"
          :model-value="String(current ?? '')"
          :options="enumSelectOptions"
          :aria-label="name"
          size="xs"
          align="right"
          :menu-min-width="148"
          @change="commitEnum"
        />
      </span>
    </template>

    <template v-else-if="param.type === 'boolean'">
      <button
        type="button"
        class="inline-bool-bar"
        :class="{ active: Boolean(current) }"
        :aria-pressed="Boolean(current)"
        :aria-label="name"
        @click="commitBoolean"
      >
        <span class="bar-left">
          <span>{{ displayLabel }}</span>
        </span>
        <span class="inline-bool-pill">
          <i />
          <span>{{ current ? '开' : '关' }}</span>
        </span>
      </button>
    </template>

    <template v-else>
      <TupleField
        v-if="param.type === 'tuple' && Array.isArray(current)"
        :type="param.valueType"
        :value="current"
        :label="name"
        :inline-label="displayLabel"
        @change="commitTuple"
      />
      <label v-else-if="param.type === 'color'" class="blender-color-bar editable" @mousedown.prevent.stop>
        <span class="bar-left">{{ displayLabel }}</span>
        <input
          type="color"
          :value="String(current)"
          :aria-label="name"
          @input="commitColor"
          @change="finishColor"
        />
      </label>
      <ScrubNumberField
        v-else-if="param.type === 'range'"
        :value="Number(current ?? 0)"
        :label="name"
        :inline-label="displayLabel"
        :value-type="param.valueType ?? 'scalar'"
        :min="param.min"
        :max="param.max"
        :step="param.step"
        :soft-range="Boolean(param.softRange)"
        :show-fill="!param.softRange"
        :aria-label="name"
        @change="commitNumber"
        @finish="emit('finish')"
      />
    </template>
  </span>
</template>

<style scoped>
.node-param-field {
  display: inline-flex;
  align-items: center;
  position: relative;
  width: 100%;
  min-width: 0;
  height: 22px;
  font-size: 11px;
  line-height: 1.4;
  --scrub-padding: 0 7px;
  --scrub-radius: 4px;
}
.blender-driven-bar,
.blender-color-bar {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
  height: 100%;
  border-radius: 4px;
}
.blender-driven-bar {
  padding: 0 7px;
  border: 1px solid rgba(56, 232, 255, 0.24);
  background: rgba(16, 30, 46, 0.78);
  color: #ccf3ff;
  cursor: default;
}
.blender-driven-bar.filled {
  background: linear-gradient(
    to right,
    rgba(34, 211, 238, 0.3) 0 var(--fill),
    rgba(16, 30, 46, 0.78) var(--fill) 100%
  );
}
.blender-driven-bar.spatial .bar-value {
  color: #8cbbe8;
}
.blender-color-bar {
  padding: 0 2px 0 7px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  background: #162032;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease;
}
.blender-color-bar.editable {
  cursor: pointer;
}
.blender-color-bar.editable:hover {
  background: #1c2940;
  border-color: rgba(148, 174, 214, 0.32);
}
.blender-color-bar.driven {
  border-color: rgba(56, 232, 255, 0.24);
  background: rgba(16, 30, 46, 0.78);
  cursor: default;
}
.blender-color-bar .bar-left {
  color: #cbd8eb;
}
.blender-color-bar input[type='color'],
.color-swatch-readonly {
  box-sizing: border-box;
  flex: 0 0 54%;
  min-width: 56px;
  height: 16px;
  border: 1px solid rgba(148, 174, 214, 0.2);
  border-radius: 3px;
  background: #0a0f18;
}
.blender-color-bar input[type='color'] {
  padding: 0;
  margin: 0;
  cursor: pointer;
}
.blender-color-bar input[type='color']:focus-visible {
  outline: 1px solid #38e8ff;
  border-color: #38e8ff;
}
.blender-color-bar input[type='color']::-webkit-color-swatch-wrapper {
  padding: 0;
}
.blender-color-bar input[type='color']::-webkit-color-swatch {
  border: 0;
  border-radius: 2px;
}
.blender-color-bar input[type='color']::-moz-color-swatch {
  border: 0;
  border-radius: 2px;
}
.color-swatch-readonly {
  display: flex;
  padding: 0;
  border-color: rgba(148, 174, 214, 0.22);
  background: #0d1524;
}
.color-swatch-readonly i {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 2px;
}
.bar-left {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  line-height: 1.4;
  font-family: 'Inter', 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color: #cbd8eb;
}
.bar-left span {
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar-value {
  font-family: var(--canvas-mono, monospace);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
  color: #e6f7ff;
}
.node-param-field :deep(.tuple-open) {
  height: 100%;
  padding: 0 7px;
  font-size: 11px;
  line-height: 1.4;
}
.inline-def-select {
  width: 100%;
  height: 100%;
}
.inline-enum-seg,
.inline-enum-select {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  min-width: 0;
  height: 100%;
  border-radius: 4px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  background: #131c2c;
}
.inline-enum-seg {
  padding: 0 2px 0 7px;
}
.inline-enum-select {
  padding: 0 0 0 7px;
}
.inline-enum-label {
  font-family: 'Inter', 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  font-size: 10.5px;
  color: #b4c6de;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.inline-seg-pills {
  display: inline-flex;
  align-items: center;
  gap: 1.5px;
  height: 16px;
  max-width: 72%;
  min-width: 0;
  padding: 1px;
  border-radius: 3px;
  background: #080d16;
  border: 1px solid rgba(148, 174, 214, 0.12);
  flex-shrink: 1;
}
.inline-seg-pills button {
  min-width: 0;
  height: 100%;
  padding: 0 4.5px;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: #879cb8;
  font-family: inherit;
  font-size: 10px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition:
    background-color 0.1s ease,
    color 0.1s ease;
}
.inline-seg-pills button:hover {
  color: #e2efff;
  background: rgba(148, 174, 214, 0.1);
}
.inline-seg-pills button.active {
  background: rgba(56, 232, 255, 0.2);
  color: #ebfcff;
  font-weight: 580;
  box-shadow: inset 0 0 0 1px rgba(56, 232, 255, 0.46);
}
.inline-enum-trigger {
  flex: 0 1 60%;
  min-width: 82px;
  height: 20px;
  border-top: 0;
  border-right: 0;
  border-bottom: 0;
  border-radius: 0 3px 3px 0;
}
.inline-bool-bar {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  background: #131c2c;
  color: #b4c6de;
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease,
    color 0.1s ease;
}
.inline-bool-bar:hover {
  background: #1a263b;
  border-color: rgba(148, 174, 214, 0.3);
  color: #e2efff;
}
.inline-bool-bar.active {
  background: rgba(56, 232, 255, 0.11);
  border-color: rgba(56, 232, 255, 0.38);
  color: #e8fcff;
}
.inline-bool-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: 10px/1 var(--canvas-mono, monospace);
  color: #7c92ad;
  flex-shrink: 0;
}
.inline-bool-pill i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #53667f;
}
.inline-bool-bar.active .inline-bool-pill {
  color: #4eeeff;
}
.inline-bool-bar.active .inline-bool-pill i {
  background: #38e8ff;
  box-shadow: 0 0 6px rgba(56, 232, 255, 0.85);
}
</style>
