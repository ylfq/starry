<script setup lang="ts">
/**
 * 画布节点卡片内联参数控件组件。
 * 根据参数类型与连线驱动态，在节点行内渲染只读实时值、颜色选择器、元组编辑按钮或可拖拽数值条，
 * 并阻止指针/键盘事件向画布容器冒泡，避免调参时误触节点拖拽或快捷键。
 */

import { computed } from 'vue'
import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_UNIFORM_GROUPS,
  nodeLabel,
  resolveAttributeDef,
  resolveUniformDef,
  type GNode,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type Param,
  type ParamValue,
} from '../graph'
import { drivenRangeFill, drivenRangeText, type DrivenParamState } from '../editor/DrivenValues'
import { portTypes } from '../editor/PortTypes'
import ScrubNumberField from './ScrubNumberField.vue'
import TupleField from './TupleField.vue'

const props = defineProps<{
  node: GNode
  param: Param
  label?: string
  drivenState?: DrivenParamState | undefined
  materialUniforms?: readonly MaterialUniformDef[] | undefined
  materialAttributes?: readonly MaterialAttributeDef[] | undefined
}>()

const emit = defineEmits<{
  change: [value: ParamValue]
  finish: []
  'open-material-defs': []
}>()

const displayLabel = computed(() => props.label ?? props.param.label)
const name = computed(() => nodeLabel(props.node) + ' · ' + displayLabel.value)
const current = computed(() => props.node.params[props.param.key])
const driven = computed(() => props.drivenState !== undefined)
const drivenFill = computed(() =>
  props.param.type === 'range' ? drivenRangeFill(props.param, props.drivenState) : null,
)
const description = computed(() => props.param.description || undefined)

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
  selectedMaterialDef.value ? portTypes[selectedMaterialDef.value.type].color : '#7b8782',
)

function commitMaterialRef(event: Event): void {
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
    :title="description"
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
        :title="description"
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
        <select
          class="inline-def-select"
          :value="selectedMaterialDef ? selectedMaterialDef.id : ''"
          :aria-label="name"
          @change="commitMaterialRef"
        >
          <option v-if="!selectedMaterialDef" value="">
            — 选择 {{ node.kind === 'uniform' ? 'Uniform' : 'Attribute' }} —
          </option>
          <template v-if="node.kind === 'uniform'">
            <optgroup v-if="customUniformOptions.length" label="自定义 Uniform">
              <option v-for="def in customUniformOptions" :key="def.id" :value="def.id">
                {{ def.name }} · {{ portTypes[def.type].short }}
              </option>
            </optgroup>
            <optgroup v-for="grp in BUILTIN_UNIFORM_GROUPS" :key="grp.label" :label="grp.label">
              <option v-for="def in grp.items" :key="def.id" :value="def.id">
                {{ def.name }} · {{ portTypes[def.type].short }}
              </option>
            </optgroup>
          </template>
          <template v-else>
            <optgroup v-if="customAttributeOptions.length" label="自定义 Attribute">
              <option v-for="def in customAttributeOptions" :key="def.id" :value="def.id">
                {{ def.name }} · {{ portTypes[def.type].short }}
              </option>
            </optgroup>
            <optgroup label="内置 · 网格顶点属性">
              <option v-for="def in BUILTIN_MATERIAL_ATTRIBUTES" :key="def.id" :value="def.id">
                {{ def.name }} · {{ portTypes[def.type].short }}
              </option>
            </optgroup>
          </template>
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
        :title="description"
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
        :title="description"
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
  border: 1px solid #2c3834;
  background: #27302d;
  color: #cde8da;
  cursor: default;
}
.blender-driven-bar.filled {
  background: linear-gradient(to right, #315c4e 0 var(--fill), #27302d var(--fill) 100%);
}
.blender-driven-bar.spatial .bar-value {
  color: #9cb8c7;
}
.blender-color-bar {
  padding: 0 2px 0 7px;
  border: 1px solid #2b2f30;
  background: #363b3c;
  box-shadow: inset 0 1px 0 #ffffff0a;
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease;
}
.blender-color-bar.editable {
  cursor: pointer;
}
.blender-color-bar.editable:hover {
  background: #404647;
  border-color: #4e5658;
}
.blender-color-bar.driven {
  border-color: #2c3834;
  background: #27302d;
  cursor: default;
}
.blender-color-bar .bar-left {
  color: #dce3df;
}
.blender-color-bar input[type='color'],
.color-swatch-readonly {
  box-sizing: border-box;
  flex: 0 0 54%;
  min-width: 56px;
  height: 16px;
  border: 1px solid #232728;
  border-radius: 3px;
  background: #232728;
}
.blender-color-bar input[type='color'] {
  padding: 0;
  margin: 0;
  cursor: pointer;
}
.blender-color-bar input[type='color']:focus-visible {
  outline: 1px solid #9be5cb;
  border-color: #9be5cb;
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
  border-color: #25302c;
  background: #25302c;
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
  font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color: #d6dfd9;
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
  color: #dff4e8;
}
.node-param-field :deep(.tuple-open) {
  height: 100%;
  padding: 0 7px;
  font-size: 11px;
  line-height: 1.4;
}
.inline-def-empty-btn {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 100%;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px dashed #4a6358;
  background: #1d2a25;
  color: #bce4d0;
  font-size: 10.5px;
  cursor: pointer;
}
.inline-def-empty-btn:hover {
  background: #253830;
  border-color: #669781;
  color: #e6fff3;
}
.inline-def-empty-btn i {
  font-style: normal;
  color: #8ad4b2;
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
.inline-def-select {
  box-sizing: border-box;
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 100%;
  padding: 0 20px 0 19px;
  border-radius: 4px;
  border: 1px solid #2e3637;
  background: #303637;
  color: #e4eee9;
  font: 11px/20px var(--canvas-mono, monospace);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inline-def-select:hover {
  background: #384041;
  border-color: #465253;
}
.inline-def-select:focus-visible {
  outline: 1px solid #8ed9bf;
  border-color: #8ed9bf;
}
.inline-def-select-wrap.unbound .inline-def-select {
  border-color: #554328;
  color: #ebd0a0;
}
.inline-def-select option {
  background: #1b2021;
  color: #e4eee9;
}
.inline-def-caret {
  position: absolute;
  right: 7px;
  font-size: 10px;
  color: #9ba7a2;
  pointer-events: none;
}
</style>
