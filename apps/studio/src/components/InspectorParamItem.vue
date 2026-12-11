<script setup lang="ts">
/**
 * 节点属性面板中的单个参数行编辑器。
 * 根据参数定义（标量范围、方阵、向量或颜色）及是否被上游连线驱动，渲染可交互控件或实时只读展示条。
 */

import { computed } from 'vue'
import type { Param, ParamValue } from '../graph'
import { laneType, matrixSize } from '../math'
import { drivenRangeFill, drivenRangeText, formatTupleLane, type DrivenParamState } from '../editor/DrivenValues'
import ScrubNumberField from './ScrubNumberField.vue'
import TupleField from './TupleField.vue'

const props = defineProps<{
  param: Param
  value: ParamValue | undefined
  driven: boolean
  drivenState: DrivenParamState | undefined
}>()

const emit = defineEmits<{
  edit: [value: ParamValue]
  finish: []
}>()

const drivenFillStyle = computed<Record<string, string> | undefined>(() => {
  if (props.param.type !== 'range') return undefined
  const pct = drivenRangeFill(props.param, props.drivenState)
  return pct !== null ? { '--fill': pct } : undefined
})

const drivenTuple = computed<number[] | null>(() =>
  props.drivenState?.kind === 'tuple' ? props.drivenState.value : null,
)

const drivenColorHex = computed<string | null>(() =>
  props.drivenState?.kind === 'color' ? props.drivenState.hex : null,
)

function tupleValue(): number[] {
  if (!Array.isArray(props.value)) throw new Error('向量或矩阵缺少分量')
  return props.value
}

function axisLabel(index: number): string {
  return 'XYZW'[index] ?? String(index + 1)
}

function editColorInput(event: Event): void {
  const input = event.currentTarget
  if (input instanceof HTMLInputElement) emit('edit', input.value)
}

function commitTuple(next: number[]): void {
  emit('edit', next)
  emit('finish')
}

function editTupleLane(index: number, nextLane: number): void {
  if (!Array.isArray(props.value)) return
  const next = props.value.slice()
  next[index] = nextLane
  emit('edit', next)
}

function toggleBoolLane(index: number): void {
  if (!Array.isArray(props.value)) return
  const next = props.value.slice()
  next[index] = next[index] ? 0 : 1
  emit('edit', next)
  emit('finish')
}
</script>

<template>
  <div class="parameter" :class="{ driven }" :title="param.description || undefined">
    <template v-if="param.type === 'range'">
      <div
        v-if="drivenState"
        class="blender-prop-bar driven-bar"
        :class="{ filled: drivenFillStyle !== undefined, spatial: drivenState.kind === 'spatial' }"
        :style="drivenFillStyle"
        :aria-label="param.label + '实时值'"
      >
        <span class="bar-left">
          <span>{{ param.label }}</span>
        </span>
        <span class="bar-value">{{ drivenRangeText(drivenState) }}</span>
      </div>
      <div v-else class="blender-prop-bar">
        <ScrubNumberField
          :value="Number(value ?? 0)"
          :label="param.label"
          :inline-label="param.label"
          :value-type="param.valueType ?? 'scalar'"
          :min="param.min"
          :max="param.max"
          :step="param.step"
          :soft-range="Boolean(param.softRange)"
          :show-fill="!param.softRange"
          :aria-label="param.label + '数值'"
          :title="param.description"
          @change="emit('edit', $event)"
          @finish="emit('finish')"
        />
      </div>
    </template>

    <template v-else-if="param.type === 'tuple'">
      <template v-if="matrixSize(param.valueType)">
        <template v-if="drivenState">
          <div v-if="drivenTuple" class="blender-prop-bar">
            <TupleField
              :type="param.valueType"
              :value="drivenTuple"
              :label="param.label"
              :inline-label="param.label"
              :title="param.description"
              readonly
            />
          </div>
          <div v-else class="blender-prop-bar driven-bar" :class="{ spatial: drivenState.kind === 'spatial' }">
            <span class="bar-left">
              <span>{{ param.label }}</span>
            </span>
            <span class="bar-value">{{ drivenRangeText(drivenState) }}</span>
          </div>
        </template>
        <div v-else class="blender-prop-bar">
          <TupleField
            :type="param.valueType"
            :value="tupleValue()"
            :label="param.label"
            :inline-label="param.label"
            :title="param.description"
            @change="commitTuple"
          />
        </div>
      </template>

      <template v-else>
        <div class="vector-group-head">
          <span>{{ param.label }}</span>
          <span v-if="driven" class="driven-badge">连线驱动</span>
        </div>
        <div
          v-if="drivenState && !drivenTuple"
          class="blender-prop-bar driven-bar"
          :class="{ spatial: drivenState.kind === 'spatial' }"
        >
          <span class="bar-left">
            <span>{{ param.label }}</span>
          </span>
          <span class="bar-value">{{ drivenRangeText(drivenState) }}</span>
        </div>
        <div v-else class="blender-vector-stack">
          <template v-if="drivenTuple">
            <div v-for="(val, i) in drivenTuple" :key="i" class="blender-prop-bar driven-bar">
              <span class="bar-left">
                <span>{{ axisLabel(i) }}</span>
              </span>
              <span class="bar-value">{{ formatTupleLane(val, laneType(param.valueType)) }}</span>
            </div>
          </template>
          <template v-else>
            <template v-for="(val, i) in tupleValue()" :key="i">
              <button
                v-if="laneType(param.valueType) === 'bool'"
                type="button"
                class="blender-prop-bar bool-bar"
                :class="{ active: !!val }"
                :aria-pressed="!!val"
                @click="toggleBoolLane(i)"
              >
                <span class="bar-left">
                  <span>{{ axisLabel(i) }}</span>
                </span>
                <span class="bar-value">{{ val ? 'true' : 'false' }}</span>
              </button>
              <div v-else class="blender-prop-bar">
                <ScrubNumberField
                  :value="val"
                  :label="param.label + ' ' + axisLabel(i)"
                  :inline-label="axisLabel(i)"
                  :value-type="laneType(param.valueType)"
                  :step="laneType(param.valueType) === 'scalar' ? 0.01 : 1"
                  :title="param.description"
                  soft-range
                  @change="editTupleLane(i, $event)"
                  @finish="emit('finish')"
                />
              </div>
            </template>
          </template>
        </div>
      </template>
    </template>

    <template v-else>
      <template v-if="drivenState">
        <div v-if="drivenColorHex" class="blender-color-row driven">
          <span class="bar-left">
            <span>{{ param.label }}</span>
          </span>
          <span class="inspector-color-control">
            <span class="color-hex">{{ drivenColorHex }}</span>
            <span class="color-preview-swatch" :style="{ background: drivenColorHex }" />
          </span>
        </div>
        <div v-else class="blender-prop-bar driven-bar" :class="{ spatial: drivenState.kind === 'spatial' }">
          <span class="bar-left">
            <span>{{ param.label }}</span>
          </span>
          <span class="bar-value">{{ drivenRangeText(drivenState) }}</span>
        </div>
      </template>
      <label v-else class="blender-color-row">
        <span class="bar-left">{{ param.label }}</span>
        <span class="inspector-color-control">
          <span class="color-hex">{{ value }}</span>
          <input
            type="color"
            :aria-label="param.label"
            :value="String(value)"
            @input="editColorInput"
            @change="emit('finish')"
          />
        </span>
      </label>
    </template>
  </div>
</template>
