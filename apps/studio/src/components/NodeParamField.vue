<script setup lang="ts">
/**
 * 画布节点卡片内联参数控件组件。
 * 根据参数类型与连线驱动态，在节点行内渲染只读实时值、颜色选择器、元组编辑按钮、
 * 预定义材质绑定下拉或可拖拽数值条，并阻止指针/键盘事件向画布容器冒泡，避免调参误触节点拖拽。
 */

import { computed } from 'vue'
import {
  nodeLabel,
  resolveAttributeDef,
  resolveUniformDef,
  type AggregatePortDef,
  type GNode,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type Param,
  type ParamValue,
} from '../graph'
import { drivenRangeFill, drivenRangeText, type DrivenParamState } from '../editor/DrivenValues'
import { portTypes } from '../editor/PortTypes'
import MaterialDefSelect from './MaterialDefSelect.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import TupleField from './TupleField.vue'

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
    ? resolveUniformDef(refId, customUniformOptions.value)
    : props.node.kind === 'attribute'
      ? resolveAttributeDef(refId, customAttributeOptions.value)
      : undefined
})

const selectedDotColor = computed(() =>
  selectedMaterialDef.value ? portTypes[selectedMaterialDef.value.type].color : '#63758f',
)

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

const selectedAggDotColor = computed(() =>
  selectedAggregateInput.value ? portTypes[selectedAggregateInput.value.type].color : '#63758f',
)

function commitAggregateInputRef(event: Event): void {
  const select = event.currentTarget
  if (!(select instanceof HTMLSelectElement)) return
  emit('change', select.value)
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
      <div class="inline-def-select-wrap" :class="{ unbound: !selectedMaterialDef }">
        <i class="inline-def-dot" :style="{ background: selectedDotColor }" aria-hidden="true" />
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
        <span class="inline-def-caret" aria-hidden="true">▾</span>
      </div>
    </template>

    <template v-else-if="isAggregateInputRefParam">
      <div class="inline-def-select-wrap" :class="{ unbound: !selectedAggregateInput }">
        <i class="inline-def-dot" :style="{ background: selectedAggDotColor }" aria-hidden="true" />
        <select
          class="inline-def-select"
          :value="selectedAggregateInput ? selectedAggregateInput.key : ''"
          :aria-label="name"
          @change="commitAggregateInputRef"
        >
          <option value="">— 选择输入端口 —</option>
          <option v-for="p in aggregateInputOptions" :key="p.key" :value="p.key">
            {{ p.label }} · {{ portTypes[p.type].short }}
          </option>
        </select>
        <span class="inline-def-caret" aria-hidden="true">▾</span>
      </div>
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
.inline-def-select-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
}
.inline-def-dot {
  position: absolute;
  left: 7px;
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  pointer-events: none;
}
.inline-def-select-wrap :deep(.inline-def-select) {
  box-sizing: border-box;
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 100%;
  padding: 0 20px 0 19px;
  border-radius: 4px;
  border: 1px solid rgba(148, 174, 214, 0.18);
  background: #162032;
  color: #eaf3fd;
  font: 11px/20px var(--canvas-mono, monospace);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inline-def-select-wrap :deep(.inline-def-select:hover) {
  background: #1c2940;
  border-color: rgba(148, 174, 214, 0.32);
}
.inline-def-select-wrap :deep(.inline-def-select:focus-visible) {
  outline: 1px solid #38e8ff;
  border-color: #38e8ff;
}
.inline-def-select-wrap.unbound :deep(.inline-def-select) {
  border-color: rgba(246, 189, 75, 0.42);
  color: #fad88e;
}
.inline-def-select-wrap :deep(.inline-def-select option) {
  background: #0e1420;
  color: #eaf3fd;
}
.inline-def-caret {
  position: absolute;
  right: 7px;
  font-size: 10px;
  color: #8ca1bc;
  pointer-events: none;
}
</style>
