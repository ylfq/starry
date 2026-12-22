<script setup lang="ts">
/**
 * 向量与方阵多分量编辑/只读查看弹窗控件。
 * 行内以紧凑摘要按钮呈现，点击后在 `Teleport` 模态框中按列主序展开所有分量，提交时一次性写回文档。
 */

import { suppressHoverUntilMove, vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import { laneType, matrixSize, typeName, validLane, type MatrixType, type VectorType } from '../../math'
import { formatTupleLane } from '../../editor/inspector/DrivenValues'
import { axisLabel } from '../../editor/utils/ui'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import ScrubNumberField from './ScrubNumberField.vue'

const props = defineProps<{
  type: VectorType | MatrixType
  value: number[]
  label: string
  inlineLabel?: string
  description?: string | undefined
  title?: string | undefined
  readonly?: boolean
}>()

const emit = defineEmits<{ change: [value: number[]] }>()

const dialog = ref<HTMLDialogElement>()
const draft = ref<number[]>([])

const matSize = computed(() => matrixSize(props.type))
const lane = computed(() => laneType(props.type))
const valid = computed(
  () => draft.value.length === props.value.length && draft.value.every(n => validLane(n, props.type)),
)
const formattedValues = computed(() => props.value.map(n => formatTupleLane(n, lane.value)).join(', '))
const summary = computed(() => (matSize.value ? `${matSize.value}×${matSize.value} 矩阵` : formattedValues.value))
const buttonTitle = computed(() => props.title || undefined)
const displayValues = computed(() => (props.readonly ? props.value : draft.value))

/** 打开分量编辑或只读查看弹窗；取消时丢弃草稿。 */
function open(): void {
  if (!props.readonly) draft.value = props.value.slice()
  suppressHoverUntilMove()
  dialog.value?.showModal()
}

function onDialogClose(): void {
  suppressHoverUntilMove()
}

function editBoolLane(index: number, event: Event): void {
  if (props.readonly) return
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  draft.value[index] = Number(input.checked)
}

function setNumericLane(index: number, value: number): void {
  if (props.readonly) return
  draft.value[index] = value
}

function save(): void {
  if (props.readonly || !valid.value) return
  emit('change', draft.value.slice())
  dialog.value?.close()
}

function laneTip(index: number) {
  const axis = laneLabel(index)
  const base = props.description?.trim() || `编辑「${props.label}」的各分量数值`
  return buildCustomPropertyTip({
    label: `${props.inlineLabel ?? props.label} · ${axis}`,
    typeId: lane.value,
    description: props.readonly
      ? `${base}（当前由上游连线驱动，展示 ${axis} 分量实时值）`
      : `${base}（${axis} 分量）`,
  })
}

/** 生成分量标签（方阵按列主序存放，每列包含 `matSize` 个元素，与 WGSL 构造顺序一致）。 */
function laneLabel(index: number): string {
  if (!matSize.value) return axisLabel(index)
  const size = matSize.value
  return `列 ${1 + Math.floor(index / size)} · 行 ${1 + (index % size)}`
}
</script>

<template>
  <button
    v-tip="buttonTitle"
    class="tuple-open"
    :class="{ readonly, 'has-label': inlineLabel !== undefined }"
    type="button"
    :aria-label="(readonly ? '查看' : '编辑') + label + '分量'"
    @click.stop="open"
  >
    <span v-if="inlineLabel !== undefined" class="tuple-label">
      <span>{{ inlineLabel }}</span>
    </span>
    <span class="tuple-summary">{{ summary }}</span>
  </button>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="studio-dialog tuple-dialog"
      :aria-label="label + '分量'"
      @close="onDialogClose"
      @keydown.stop
      @click.stop
      @pointerdown.stop
    >
      <form @submit.prevent="save">
        <header>
          <span class="tuple-type-tag">{{ typeName(type) }}{{ readonly ? ' · 连线驱动' : '' }}</span>
          <h2>{{ label }}</h2>
        </header>
        <div class="tuple-grid" :style="{ '--lanes': matSize ?? Math.min(4, value.length) }">
          <label v-for="(_, i) in displayValues" :key="i" v-port-tip="laneTip(i)">
            {{ laneLabel(i) }}
            <input
              v-if="lane === 'bool'"
              type="checkbox"
              :checked="!!displayValues[i]"
              :disabled="readonly"
              @change="editBoolLane(i, $event)"
            />
            <input
              v-else-if="readonly"
              type="text"
              readonly
              disabled
              :value="formatTupleLane(displayValues[i] ?? 0, lane)"
            />
            <span v-else class="tuple-lane-scrub">
              <ScrubNumberField
                :value="draft[i] ?? 0"
                :label="label + ' ' + laneLabel(i)"
                :value-type="lane"
                :step="lane === 'scalar' ? 0.01 : 1"
                soft-range
                @change="setNumericLane(i, $event)"
              />
            </span>
          </label>
        </div>
        <footer>
          <button type="button" @click="dialog?.close()">{{ readonly ? '关闭' : '取消' }}</button>
          <button v-if="!readonly" class="primary" type="submit" :disabled="!valid">应用</button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.tuple-open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 0 8px;
  border: 1px solid rgba(148, 174, 214, 0.16);
  border-radius: 4px;
  background: #162032;
  color: #ebf3fc;
  font: 11px/1.4 var(--mono, monospace);
  font-variant-numeric: tabular-nums;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
  cursor: pointer;
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease;
}
.tuple-open.has-label {
  justify-content: space-between;
}
.tuple-open:hover:enabled {
  background: #1c2940;
  border-color: rgba(148, 174, 214, 0.32);
}
.tuple-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  line-height: 1.4;
  font-family: 'Inter', 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color: #c9d7ea;
}
.tuple-label span {
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tuple-summary {
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  color: #f2f8ff;
}
.tuple-open.readonly {
  border-color: rgba(56, 232, 255, 0.25);
  background: rgba(16, 30, 46, 0.78);
  color: #ccf3ff;
}
.tuple-open.readonly:hover:enabled {
  background: rgba(22, 42, 62, 0.88);
  border-color: rgba(56, 232, 255, 0.42);
}
.tuple-dialog {
  padding: 20px;
  width: min(410px, calc(100vw - 24px));
}
.tuple-type-tag {
  display: inline-block;
  font: 600 10.5px/1.2 var(--mono, monospace);
  color: var(--accent);
}
.tuple-dialog h2 {
  font-size: 17px;
  margin: 4px 0 14px;
}
.tuple-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(var(--lanes), minmax(0, 1fr));
}
.tuple-grid label {
  display: grid;
  gap: 5px;
  font: 11px var(--mono, monospace);
  color: var(--text-2);
}
.tuple-lane-scrub {
  display: inline-flex;
  width: 100%;
  height: 28px;
  font: 12px/1 var(--mono, monospace);
  --scrub-radius: 4px;
  --scrub-border: rgba(148, 174, 214, 0.2);
  --scrub-bg: #141c2c;
  --scrub-color: #eef5fd;
  --scrub-padding: 0 7px;
}
.tuple-grid input {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 7px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #080c14;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}
.tuple-grid input:disabled {
  background: rgba(16, 30, 46, 0.7);
  border-color: rgba(56, 232, 255, 0.25);
  color: #ccf3ff;
  opacity: 1;
  cursor: default;
}
.tuple-grid input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: #38e8ff;
}
.tuple-dialog footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 18px;
}
.tuple-dialog footer button {
  padding: 6px 13px;
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: var(--radius-sm);
  font-size: 12px;
}
.tuple-dialog footer button.primary {
  background: linear-gradient(135deg, #4df0ff 0%, #1ec8e8 100%);
  border-color: transparent;
  color: #04131c;
}
.tuple-dialog .primary:disabled {
  opacity: 0.45;
}
</style>
