<script setup lang="ts">
/**
 * 通用 Blender 风格水平拖拽/点击输入数值控件（零领域依赖）。
 * 支持左右拖拽平滑调参（按住 Shift 10× 精细微调）、单击或键入数字进入文本编辑以及有界填充进度条。
 */

import { computed, nextTick, ref, watch } from 'vue'
import { vTip } from '../directives/vTip'

/** 数值拖拽控件支持的数据模式：浮点、有符号整数、无符号整数与布尔开关。 */
export type ScrubValueMode = 'float' | 'int' | 'uint' | 'bool'

const props = withDefaults(
  defineProps<{
    value: number
    label: string
    inlineLabel?: string | undefined
    mode?: ScrubValueMode
    min?: number | undefined
    max?: number | undefined
    step?: number
    softRange?: boolean
    showFill?: boolean
    ariaLabel?: string | undefined
    title?: string | undefined
    format?: ((value: number, mode: ScrubValueMode) => string) | undefined
    sanitize?: ((raw: number) => number | null) | undefined
  }>(),
  {
    mode: 'float',
    step: 0.01,
    softRange: true,
    showFill: false,
  },
)

const emit = defineEmits<{ change: [value: number]; finish: [] }>()

const inputEl = ref<HTMLInputElement>()
const editing = ref(false)
const scrubbing = ref(false)
const draft = ref('')

let dragState: {
  pointerId: number
  startX: number
  startValue: number
  barWidth: number
  moved: boolean
} | null = null

const isFloat = computed(() => props.mode === 'float')

// ==================== 数值规范化与拖拽增量换算 ====================

function defaultFormatFloat(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const clean = Math.abs(value) < 5e-4 ? 0 : value
  return clean.toFixed(2).replace(/\.?0+$/, '') || '0'
}

function defaultSanitize(raw: number): number | null {
  if (!Number.isFinite(raw)) return null
  let next = raw
  if (!props.softRange && props.min !== undefined && props.max !== undefined) {
    next = Math.max(props.min, Math.min(props.max, next))
  }
  if (props.mode === 'bool') return next === 0 ? 0 : 1
  if (props.mode === 'int') return Math.max(-2147483648, Math.min(2147483647, Math.trunc(next)))
  if (props.mode === 'uint') return Math.max(0, Math.min(4294967295, Math.trunc(next)))
  if (!Number.isFinite(Math.fround(next))) return null
  return Object.is(next, -0) ? 0 : next
}

function sanitizeValue(raw: number): number | null {
  return props.sanitize ? props.sanitize(raw) : defaultSanitize(raw)
}

/** 根据水平拖拽像素位移、控件宽度与精细模式（Shift）计算数值增量。 */
function computeDelta(dx: number, barWidth: number, fine: boolean): number {
  const scale = fine ? 0.1 : 1
  if (props.mode === 'bool') {
    const stepPx = 24 / scale
    return Math.round(dx / stepPx)
  }
  const effectiveWidth = Math.max(120, barWidth)
  if (!props.softRange && props.min !== undefined && props.max !== undefined && props.max > props.min) {
    return (dx / effectiveWidth) * (props.max - props.min) * scale
  }
  if (props.mode === 'int' || props.mode === 'uint') {
    const pxPerStep = 8 / scale
    return Math.round(dx / pxPerStep) * Math.max(1, Math.round(props.step))
  }
  let perPx: number
  if (props.step >= 1) {
    const span = props.min !== undefined && props.max !== undefined ? props.max - props.min : 100
    perPx = span >= 200 ? 0.5 : 0.25
  } else {
    perPx = 0.01
  }
  return dx * perPx * scale
}

function computeScrubbed(startValue: number, dx: number, barWidth: number, fine: boolean): number | null {
  const raw = startValue + computeDelta(dx, barWidth, fine)
  if (!Number.isFinite(raw)) return null
  if (isFloat.value && props.softRange) {
    const rounded = Number(raw.toFixed(2))
    const clean = Object.is(rounded, -0) ? 0 : rounded
    return sanitizeValue(clean)
  }
  const normalized = sanitizeValue(raw)
  if (normalized === null) return null
  if (isFloat.value) {
    const rounded = Number(normalized.toFixed(2))
    return Object.is(rounded, -0) ? 0 : rounded
  }
  return normalized
}

const formatted = computed(() => {
  if (props.format) return props.format(props.value, props.mode)
  if (isFloat.value) return defaultFormatFloat(props.value)
  return Number.isFinite(props.value) ? String(Math.trunc(props.value)) : '0'
})

const fillPercent = computed(() => {
  if (!props.showFill || props.softRange || props.min === undefined || props.max === undefined || props.max <= props.min) {
    return null
  }
  const pct = Math.max(0, Math.min(100, ((props.value - props.min) / (props.max - props.min)) * 100))
  return `${pct}%`
})

const displayTitle = computed(() => props.title || undefined)

watch(
  () => props.value,
  next => {
    if (!editing.value) draft.value = String(next)
  },
)

// ==================== 文本直编态与指针拖拽状态机 ====================

function enterEdit(initialText?: string): void {
  editing.value = true
  draft.value = initialText !== undefined ? initialText : String(props.value)
  void nextTick(() => {
    const el = inputEl.value
    if (!el) return
    el.focus()
    if (initialText === undefined) el.select()
    else el.setSelectionRange(el.value.length, el.value.length)
  })
}

function commitEdit(): void {
  if (!editing.value) return
  const text = (inputEl.value?.value ?? draft.value).trim()
  const parsed = text === '' ? Number.NaN : Number(text)
  const next = sanitizeValue(parsed)
  editing.value = false
  if (next !== null && !Object.is(next, props.value)) {
    emit('change', next)
  }
  emit('finish')
}

function cancelEdit(): void {
  editing.value = false
  draft.value = String(props.value)
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || editing.value) return
  const target = event.currentTarget
  if (!(target instanceof HTMLElement)) return
  event.preventDefault()
  dragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startValue: props.value,
    barWidth: target.getBoundingClientRect().width,
    moved: false,
  }
  target.setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!dragState || dragState.pointerId !== event.pointerId) return
  const dx = event.clientX - dragState.startX
  if (!dragState.moved) {
    if (Math.abs(dx) < 3) return
    dragState.moved = true
    scrubbing.value = true
  }
  const next = computeScrubbed(dragState.startValue, dx, dragState.barWidth, event.shiftKey)
  if (next !== null && !Object.is(next, props.value)) {
    emit('change', next)
  }
}

function endPointer(event: PointerEvent, cancelled = false): void {
  if (!dragState || dragState.pointerId !== event.pointerId) return
  const target = event.currentTarget
  if (target instanceof HTMLElement && target.hasPointerCapture(event.pointerId)) {
    target.releasePointerCapture(event.pointerId)
  }
  const wasMoved = dragState.moved
  dragState = null
  scrubbing.value = false
  if (wasMoved) {
    emit('finish')
  } else if (!cancelled) {
    enterEdit()
  }
}

/** 展示态键盘快捷操作：回车/空格进入编辑，方向键按步长微调，直接键入数字字符即时进入输入态。 */
function onDisplayKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    enterEdit()
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'ArrowUp') {
    event.preventDefault()
    const dir = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1
    const baseStep = isFloat.value ? (event.shiftKey ? 0.01 : Math.max(0.01, props.step)) : Math.max(1, props.step)
    const raw = props.value + dir * baseStep
    const next = sanitizeValue(isFloat.value ? Number(raw.toFixed(2)) : raw)
    if (next !== null && !Object.is(next, props.value)) {
      emit('change', next)
      emit('finish')
    }
    return
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[0-9.\-+]$/.test(event.key)) {
    event.preventDefault()
    enterEdit(event.key)
  }
}
</script>

<template>
  <span class="scrub-field" :class="{ editing, scrubbing, 'has-label': inlineLabel !== undefined }">
    <input
      v-if="editing"
      ref="inputEl"
      type="text"
      :inputmode="isFloat ? 'decimal' : 'numeric'"
      autocomplete="off"
      spellcheck="false"
      class="scrub-input"
      :value="draft"
      :aria-label="ariaLabel ?? label"
      @input="draft = inputEl?.value ?? draft"
      @blur="commitEdit"
      @keydown.enter.prevent="inputEl?.blur()"
      @keydown.esc.prevent="cancelEdit"
    />
    <span
      v-else
      v-tip="displayTitle"
      class="scrub-display"
      :class="{ filled: fillPercent !== null }"
      role="spinbutton"
      tabindex="0"
      :aria-label="ariaLabel ?? label"
      :aria-valuenow="value"
      :aria-valuemin="softRange ? undefined : min"
      :aria-valuemax="softRange ? undefined : max"
      :style="fillPercent !== null ? { '--fill': fillPercent } : undefined"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="endPointer($event)"
      @pointercancel="endPointer($event, true)"
      @keydown="onDisplayKeydown"
    >
      <span v-if="inlineLabel !== undefined" class="scrub-label">{{ inlineLabel }}</span>
      <span class="scrub-value">{{ formatted }}</span>
    </span>
  </span>
</template>

<style scoped>
.scrub-field {
  display: inline-flex;
  align-items: center;
  width: 100%;
  height: 100%;
  min-width: 0;
}
.scrub-display,
.scrub-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: var(--scrub-padding, 0 8px);
  margin: 0;
  border: 1px solid var(--scrub-border, rgba(148, 174, 214, 0.16));
  border-radius: var(--scrub-radius, 4px);
  background: var(--scrub-bg, #162032);
  color: var(--scrub-color, #ebf3fc);
  font: inherit;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}
.scrub-display {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  line-height: 1.4;
  overflow: hidden;
  cursor: ew-resize;
  user-select: none;
  touch-action: none;
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease;
}
.scrub-field.has-label .scrub-display {
  justify-content: space-between;
}
.scrub-label {
  font-family: 'Inter', 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  line-height: 1.4;
  color: var(--scrub-label-color, #c9d7ea);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.scrub-value {
  font-family: var(--scrub-mono, var(--canvas-mono, var(--mono, monospace)));
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  color: var(--scrub-value-color, #f2f8ff);
  white-space: nowrap;
  flex-shrink: 0;
}
.scrub-display.filled {
  background: linear-gradient(
    to right,
    var(--scrub-fill, rgba(34, 211, 238, 0.28)) 0 var(--fill),
    var(--scrub-bg, #162032) var(--fill) 100%
  );
}
.scrub-display:hover {
  background: var(--scrub-bg-hover, #1c2940);
  border-color: var(--scrub-border-hover, rgba(148, 174, 214, 0.32));
}
.scrub-display.filled:hover {
  background: linear-gradient(
    to right,
    var(--scrub-fill-hover, rgba(56, 232, 255, 0.36)) 0 var(--fill),
    var(--scrub-bg-hover, #1c2940) var(--fill) 100%
  );
}
.scrub-field.scrubbing .scrub-display {
  border-color: #38e8ff;
}
.scrub-field.scrubbing .scrub-display.filled {
  background: linear-gradient(
    to right,
    var(--scrub-fill-active, rgba(56, 232, 255, 0.45)) 0 var(--fill),
    var(--scrub-bg-hover, #1c2940) var(--fill) 100%
  );
}
.scrub-display:focus-visible,
.scrub-input:focus-visible {
  outline: 1px solid #38e8ff;
  outline-offset: -1px;
  border-color: #38e8ff;
}
.scrub-input {
  background: #070b12;
  border-color: #38e8ff;
  color: #f4fbff;
  font-family: var(--scrub-mono, var(--canvas-mono, var(--mono, monospace)));
  font-variant-numeric: tabular-nums;
  text-align: right;
  box-shadow: none;
}
</style>
