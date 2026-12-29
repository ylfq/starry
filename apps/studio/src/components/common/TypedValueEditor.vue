<script setup lang="ts">
/**
 * 通用 19 种 WGSL 数值/布尔/向量/颜色/方阵默认值编辑器（纯 props/emits）。
 * 统一服务于「材质定义 · Uniform 默认值」与「自定义节点 · 输入端口默认值」，消除重复逻辑与模板。
 */

import { vPortTip, type PortTipContent } from '@starry/node-canvas'
import { computed } from 'vue'
import { uniformValueToLanes, type MaterialUniformValue } from '../../graph'
import { isScalarType, laneType, matrixSize, type MathType, type MatrixType, type VectorType } from '../../math'
import { rgbLanesToHex } from '../../editor/utils/color'
import { axisLabel } from '../../editor/utils/ui'
import ScrubNumberField from './ScrubNumberField.vue'
import TupleField from './TupleField.vue'

const props = withDefaults(
  defineProps<{
    type: MathType
    value: MaterialUniformValue | undefined
    label: string
    valueLabel?: string
    matrixDescription: string
    tipOf: (laneIndex?: number) => PortTipContent
  }>(),
  {
    valueLabel: '默认值',
  },
)

const emit = defineEmits<{
  change: [next: MaterialUniformValue]
  finish: []
}>()

const lanes = computed(() => uniformValueToLanes(props.value, props.type))
const colorHex = computed(() => rgbLanesToHex(lanes.value))

function toggleBool(): void {
  emit('change', !Boolean(props.value))
  emit('finish')
}

function editScalar(next: number): void {
  emit('change', next)
}

function commitMatrix(next: number[]): void {
  emit('change', next)
  emit('finish')
}

function editLane(index: number, nextLane: number): void {
  const next = lanes.value.slice()
  next[index] = nextLane
  emit('change', next)
}

function toggleBoolLane(index: number): void {
  const next = lanes.value.slice()
  next[index] = next[index] ? 0 : 1
  emit('change', next)
  emit('finish')
}

function editColorSwatch(event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const hex = input.value.replace('#', '')
  if (hex.length !== 6) return
  const r = Number((parseInt(hex.slice(0, 2), 16) / 255).toFixed(4))
  const g = Number((parseInt(hex.slice(2, 4), 16) / 255).toFixed(4))
  const b = Number((parseInt(hex.slice(4, 6), 16) / 255).toFixed(4))
  emit('change', [r, g, b])
}
</script>

<template>
  <div class="def-value-area">
    <template v-if="type === 'bool'">
      <button
        v-port-tip="tipOf()"
        type="button"
        class="blender-prop-bar bool-bar def-bool-btn"
        :class="{ active: Boolean(value) }"
        :aria-pressed="Boolean(value)"
        @click="toggleBool"
      >
        <span class="bar-left"><span>{{ valueLabel }}</span></span>
        <span class="bar-value">{{ value ? 'true' : 'false' }}</span>
      </button>
    </template>

    <template v-else-if="isScalarType(type)">
      <div v-port-tip="tipOf()" class="blender-prop-bar">
        <ScrubNumberField
          :value="typeof value === 'number' ? value : 0"
          :label="label + ' ' + valueLabel"
          :inline-label="valueLabel"
          :value-type="type"
          :step="type === 'scalar' ? 0.01 : 1"
          soft-range
          @change="editScalar"
          @finish="emit('finish')"
        />
      </div>
    </template>

    <template v-else-if="matrixSize(type)">
      <div v-port-tip="tipOf()" class="blender-prop-bar">
        <TupleField
          :type="type as MatrixType"
          :value="lanes"
          :label="label + ' ' + valueLabel"
          :inline-label="valueLabel === '默认值' ? '默认矩阵' : '矩阵值'"
          :description="matrixDescription"
          @change="commitMatrix"
        />
      </div>
    </template>

    <template v-else>
      <div v-port-tip="tipOf()" class="def-vec-head">
        <span>{{ valueLabel }}</span>
        <input
          v-if="type === 'color'"
          type="color"
          class="def-color-swatch"
          aria-label="拾取 RGB 颜色"
          :value="colorHex"
          @input="editColorSwatch"
          @change="emit('finish')"
        />
      </div>
      <div class="def-vec-grid" :data-lanes="lanes.length">
        <template v-for="(laneVal, laneIdx) in lanes" :key="laneIdx">
          <button
            v-if="laneType(type as VectorType) === 'bool'"
            v-port-tip="tipOf(laneIdx)"
            type="button"
            class="blender-prop-bar bool-bar def-bool-lane"
            :class="{ active: Boolean(laneVal) }"
            :aria-pressed="Boolean(laneVal)"
            @click="toggleBoolLane(laneIdx)"
          >
            <span>{{ axisLabel(laneIdx) }}</span>
            <strong>{{ laneVal ? 'T' : 'F' }}</strong>
          </button>
          <div v-else v-port-tip="tipOf(laneIdx)" class="blender-prop-bar">
            <ScrubNumberField
              :value="laneVal"
              :label="label + ' ' + axisLabel(laneIdx)"
              :inline-label="axisLabel(laneIdx)"
              :value-type="laneType(type)"
              :step="laneType(type) === 'scalar' ? 0.01 : 1"
              soft-range
              @change="editLane(laneIdx, $event)"
              @finish="emit('finish')"
            />
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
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
</style>
