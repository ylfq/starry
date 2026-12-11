<script setup lang="ts">
/**
 * 向量与方阵多分量编辑/只读查看弹窗控件。
 * 行内以紧凑摘要按钮呈现，点击后在 `Teleport` 模态框中按列主序展开所有分量，提交时一次性写回文档。
 */

import { computed, ref } from 'vue'
import { laneType, matrixSize, typeName, validLane, type MatrixType, type VectorType } from '../math'
import { formatTupleLane } from '../editor/DrivenValues'
import ScrubNumberField from './ScrubNumberField.vue'

const props = defineProps<{
  type: VectorType | MatrixType
  value: number[]
  label: string
  inlineLabel?: string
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
  dialog.value?.showModal()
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

/** 生成分量标签（方阵按列主序存放，每列包含 `matSize` 个元素，与 WGSL 构造顺序一致）。 */
function laneLabel(index: number): string {
  if (!matSize.value) return 'XYZW'[index] ?? String(index + 1)
  const size = matSize.value
  return `列 ${1 + Math.floor(index / size)} · 行 ${1 + (index % size)}`
}
</script>

<template>
  <button
    class="tuple-open"
    :class="{ readonly, 'has-label': inlineLabel !== undefined }"
    type="button"
    :title="buttonTitle"
    :aria-label="(readonly ? '查看' : '编辑') + label + '分量'"
    @click.stop="open"
  >
    <span v-if="inlineLabel !== undefined" class="tuple-label">
      <span>{{ inlineLabel }}</span>
    </span>
    <span class="tuple-summary">{{ summary }}</span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="tuple-dialog" :aria-label="label + '分量'" @keydown.stop @click.stop @pointerdown.stop>
      <form @submit.prevent="save">
        <header>
          <div class="eyebrow mint">{{ typeName(type) }}{{ readonly ? ' · 连线驱动' : '' }}</div>
          <h2>{{ label }}</h2>
        </header>
        <div class="tuple-grid" :style="{ '--lanes': matSize ?? Math.min(4, value.length) }">
          <label v-for="(_, i) in displayValues" :key="i">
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
  border: 1px solid #2b2f30;
  border-radius: 4px;
  background: #363b3c;
  color: #ebefed;
  font: 11px/1.4 var(--mono, monospace);
  font-variant-numeric: tabular-nums;
  box-shadow: inset 0 1px 0 #ffffff0a;
  cursor: pointer;
  transition:
    background-color 0.1s ease,
    border-color 0.1s ease;
}
.tuple-open.has-label {
  justify-content: space-between;
}
.tuple-open:hover:enabled {
  background: #404647;
  border-color: #4e5658;
}
.tuple-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  line-height: 1.4;
  font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  color: #dce3df;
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
  color: #f1f6f3;
}
.tuple-open.readonly {
  border-color: #2f3c37;
  background: #27302d;
  color: #cde8da;
}
.tuple-open.readonly:hover:enabled {
  background: #2e3a36;
  border-color: #476258;
}
.tuple-dialog {
  padding: 18px;
  width: min(400px, calc(100vw - 24px));
  background: #202623;
  color: #e0e9e3;
  border: 1px solid #47574d;
  border-radius: 8px;
  box-shadow: 0 16px 50px #0008;
}
.tuple-dialog::backdrop {
  background: #080d0bbd;
}
.tuple-dialog h2 {
  font-size: 18px;
  margin: 6px 0 14px;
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
  color: #adbbaf;
}
.tuple-lane-scrub {
  display: inline-flex;
  width: 100%;
  height: 28px;
  font: 12px/1 var(--mono, monospace);
  --scrub-radius: 3px;
  --scrub-border: #48554d;
  --scrub-bg: #171e19;
  --scrub-color: #e4ede6;
  --scrub-padding: 0 6px;
}
.tuple-grid input {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 5px;
  border-radius: 3px;
  border: 1px solid #48554d;
  background: #171e19;
  color: #e4ede6;
  font-variant-numeric: tabular-nums;
}
.tuple-grid input:disabled {
  background: #1b2420;
  border-color: #3c4c45;
  color: #cde8da;
  opacity: 1;
  cursor: default;
}
.tuple-grid input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: #8ed9b4;
}
.tuple-dialog footer {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 18px;
}
.tuple-dialog footer button {
  padding: 6px 12px;
  border: 1px solid #46534a;
  border-radius: 4px;
}
.tuple-dialog .primary:disabled {
  opacity: 0.45;
}
</style>
