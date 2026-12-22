<script setup lang="ts">
/**
 * WGSL 标量类型的拖拽数值输入适配组件。
 * 薄封装 `@starry/node-canvas` 的通用 `ScrubNumberField`，注入 WGSL 浮点读数格式化与值域规整规则。
 */

import { ScrubNumberField as CoreScrubNumberField, type ScrubValueMode } from '@starry/node-canvas'
import { computed } from 'vue'
import { sanitizeScrubValue } from '../../graph'
import { formatScalarReadout } from '../../gpu/readout/ReadoutPlanner'
import type { ScalarType } from '../../math'

const props = withDefaults(
  defineProps<{
    value: number
    label: string
    inlineLabel?: string
    valueType?: ScalarType
    min?: number
    max?: number
    step?: number
    softRange?: boolean
    showFill?: boolean
    ariaLabel?: string | undefined
    title?: string | undefined
  }>(),
  {
    valueType: 'scalar',
    step: 0.01,
    softRange: true,
    showFill: false,
  },
)

const emit = defineEmits<{ change: [value: number]; finish: [] }>()

const mode = computed<ScrubValueMode>(() => (props.valueType === 'scalar' ? 'float' : props.valueType))

function formatValue(val: number, currentMode: ScrubValueMode): string {
  if (currentMode === 'float') return formatScalarReadout(val)
  return Number.isFinite(val) ? String(Math.trunc(val)) : '0'
}

function sanitizeValue(raw: number): number | null {
  return sanitizeScrubValue(
    {
      label: props.label,
      valueType: props.valueType,
      min: props.min,
      max: props.max,
      step: props.step,
      softRange: props.softRange,
    },
    raw,
  )
}
</script>

<template>
  <CoreScrubNumberField
    :value="value"
    :label="label"
    :inline-label="inlineLabel"
    :mode="mode"
    :min="min"
    :max="max"
    :step="step"
    :soft-range="softRange"
    :show-fill="showFill"
    :aria-label="ariaLabel"
    :title="title"
    :format="formatValue"
    :sanitize="sanitizeValue"
    @change="emit('change', $event)"
    @finish="emit('finish')"
  />
</template>
