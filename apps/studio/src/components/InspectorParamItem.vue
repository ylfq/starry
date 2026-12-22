<script setup lang="ts">
/**
 * 节点属性面板中的单个参数行编辑器。
 * 支持标量范围、方阵、向量、颜色、离散枚举（分段胶囊或下拉框）、布尔开关与位图贴图资产（内置选择 + 本地上传）。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import type { Kind, Param, ParamValue } from '../graph'
import { BUILTIN_TEXTURE_ASSETS, type TextureAssetRecord } from '../gpu'
import { laneCount, laneType, matrixSize } from '../math'
import { drivenRangeFill, drivenRangeText, formatTupleLane, type DrivenParamState } from '../editor/DrivenValues'
import { buildParamPortTip } from '../editor/PortDescriptions'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import StudioSelect, { type StudioSelectGroup, type StudioSelectOption } from './StudioSelect.vue'
import TupleField from './TupleField.vue'

const props = defineProps<{
  nodeKind: Kind
  nodeTitle: string
  param: Param
  value: ParamValue | undefined
  driven: boolean
  drivenState: DrivenParamState | undefined
  assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
}>()

const emit = defineEmits<{
  edit: [value: ParamValue]
  uploadAsset: [record: TextureAssetRecord]
  finish: []
}>()

const assetFileInput = ref<HTMLInputElement>()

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

const enumSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  props.param.type === 'enum'
    ? props.param.options.map(opt => ({
        value: opt.value,
        label: opt.label,
      }))
    : [],
)

const assetSelectGroups = computed<readonly StudioSelectGroup[]>(() => {
  const groups: StudioSelectGroup[] = []
  const imported = Object.entries(props.assets ?? {}).map(([id, rec]) => ({
    value: id,
    label: rec.name,
    ...(rec.width !== undefined && rec.height !== undefined ? { badge: `${rec.width}×${rec.height}` } : {}),
    dotColor: '#38e8ff',
  }))
  if (imported.length > 0) {
    groups.push({ label: '项目已导入贴图', options: imported })
  }
  groups.push({
    label: '内置程序化测试纹理',
    options: BUILTIN_TEXTURE_ASSETS.map(opt => ({
      value: opt.id,
      label: opt.label,
      dotColor: '#d4956a',
    })),
  })
  return groups
})

function tupleValue(): number[] {
  if (Array.isArray(props.value)) return props.value
  return props.param.type === 'tuple' ? Array.from({ length: laneCount(props.param.valueType) }, () => 0) : []
}

const isVectorTuple = computed(() => props.param.type === 'tuple' && !matrixSize(props.param.valueType))
const paramTip = computed(() => buildParamPortTip(props.nodeKind, props.nodeTitle, props.param))

function laneTip(index: number) {
  return buildParamPortTip(props.nodeKind, props.nodeTitle, props.param, axisLabel(index))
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

function selectEnum(nextVal: string): void {
  if (props.value === nextVal) return
  emit('edit', nextVal)
  emit('finish')
}

function toggleBoolean(): void {
  emit('edit', !Boolean(props.value))
  emit('finish')
}

function selectAsset(nextId: string): void {
  if (props.value === nextId) return
  emit('edit', nextId)
  emit('finish')
}

function normalizeTextParam(raw: string, identifier?: boolean, maxLength = 48): string {
  const trimmed = raw.trim().slice(0, maxLength)
  if (!identifier || trimmed === '') return trimmed
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_]/g, '_')
  return /^[0-9]/.test(cleaned) ? `_${cleaned}`.slice(0, maxLength) : cleaned
}

function onStringInputCommit(event: Event): void {
  if (props.param.type !== 'string') return
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const next = normalizeTextParam(input.value, props.param.identifier, props.param.maxLength ?? 48)
  if (input.value !== next) input.value = next
  if (next !== String(props.value ?? '')) {
    emit('edit', next)
  }
  emit('finish')
}

function onStringKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    const input = event.currentTarget
    if (input instanceof HTMLInputElement) input.blur()
  }
}

/** 读取本地图片并在超出 1024px 时自动等比缩放为原生二进制 `Blob`（零 Base64 字符串膨胀，直接交由 IndexedDB 托管）。 */
async function onAssetFileChosen(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  input.value = ''
  if (!file || !file.type.startsWith('image/')) return

  const objectUrl = URL.createObjectURL(file)
  let img: HTMLImageElement
  try {
    img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('解码图片失败'))
      el.src = objectUrl
    })
  } catch {
    return
  } finally {
    URL.revokeObjectURL(objectUrl)
  }

  const maxSide = 1024
  let w = Math.max(1, img.naturalWidth)
  let h = Math.max(1, img.naturalHeight)
  let blob: Blob = file

  if (w > maxSide || h > maxSide || file.size > 750_000) {
    const scale = Math.min(1, maxSide / Math.max(w, h))
    w = Math.max(1, Math.round(w * scale))
    h = Math.max(1, Math.round(h * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx2d = canvas.getContext('2d')
    if (ctx2d) {
      ctx2d.drawImage(img, 0, 0, w, h)
      const mime = file.type === 'image/png' ? 'image/png' : 'image/webp'
      const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, 0.9))
      if (encoded) blob = encoded
    }
  }

  emit('uploadAsset', {
    name: file.name.slice(0, 48),
    blob,
    width: w,
    height: h,
  })
  emit('finish')
}
</script>

<template>
  <div v-port-tip="isVectorTuple ? undefined : paramTip" class="parameter" :class="{ driven }">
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
          @change="emit('edit', $event)"
          @finish="emit('finish')"
        />
      </div>
    </template>

    <template v-else-if="param.type === 'enum'">
      <div v-if="param.segmented" class="enum-param-row">
        <span class="enum-label">{{ param.label }}</span>
        <div class="enum-pills" role="group" :aria-label="param.label">
          <button
            v-for="opt in param.options"
            :key="opt.value"
            type="button"
            :class="{ active: String(value) === opt.value }"
            :aria-pressed="String(value) === opt.value"
            @click="selectEnum(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>
      <div v-else class="enum-select-row">
        <span class="enum-label">{{ param.label }}</span>
        <StudioSelect
          class="enum-select-control"
          :model-value="String(value ?? '')"
          :options="enumSelectOptions"
          :aria-label="param.label"
          align="right"
          :menu-min-width="160"
          @change="selectEnum"
        />
      </div>
    </template>

    <template v-else-if="param.type === 'boolean'">
      <button
        type="button"
        class="blender-prop-bar bool-bar config-bool"
        :class="{ active: Boolean(value) }"
        :aria-pressed="Boolean(value)"
        @click="toggleBoolean"
      >
        <span class="bar-left">
          <span>{{ param.label }}</span>
        </span>
        <span class="bool-indicator">
          <i />
          {{ value ? '开启' : '关闭' }}
        </span>
      </button>
    </template>

    <template v-else-if="param.type === 'string'">
      <label class="string-param-row">
        <span class="enum-label">{{ param.label }}</span>
        <input
          type="text"
          class="string-param-input"
          :class="{ mono: param.identifier }"
          :value="String(value ?? '')"
          :placeholder="param.placeholder"
          :maxlength="param.maxLength ?? 48"
          :aria-label="param.label"
          spellcheck="false"
          autocomplete="off"
          @change="onStringInputCommit"
          @keydown="onStringKeydown"
        />
      </label>
    </template>

    <template v-else-if="param.type === 'asset'">
      <div class="asset-param-box">
        <div class="asset-head">
          <span class="enum-label">{{ param.label }}</span>
          <button type="button" class="asset-upload-btn" @click="assetFileInput?.click()">
            <Icon name="folder" :size="12" />
            上传图片
          </button>
        </div>
        <StudioSelect
          class="asset-select"
          :model-value="String(value ?? 'builtin:checker')"
          :groups="assetSelectGroups"
          :aria-label="param.label"
          :menu-min-width="220"
          @change="selectAsset"
        />
        <input
          ref="assetFileInput"
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          @change="onAssetFileChosen"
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
              :description="paramTip.description"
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
            :description="paramTip.description"
            @change="commitTuple"
          />
        </div>
      </template>

      <template v-else>
        <div v-port-tip="paramTip" class="vector-group-head">
          <span>{{ param.label }}</span>
          <span v-if="driven" class="driven-badge">连线驱动</span>
        </div>
        <div
          v-if="drivenState && !drivenTuple"
          v-port-tip="paramTip"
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
            <div v-for="(val, i) in drivenTuple" :key="i" v-port-tip="laneTip(i)" class="blender-prop-bar driven-bar">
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
                v-port-tip="laneTip(i)"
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
              <div v-else v-port-tip="laneTip(i)" class="blender-prop-bar">
                <ScrubNumberField
                  :value="val"
                  :label="param.label + ' ' + axisLabel(i)"
                  :inline-label="axisLabel(i)"
                  :value-type="laneType(param.valueType)"
                  :step="laneType(param.valueType) === 'scalar' ? 0.01 : 1"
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

<style scoped>
.enum-param-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 4px 0 2px;
}
.enum-select-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
}
.enum-label {
  font-size: 11px;
  color: var(--text-2);
}
.enum-pills {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(52px, 1fr));
  gap: 3px;
  padding: 2px;
  border-radius: 5px;
  background: #070a10;
  border: 1px solid var(--border);
}
.enum-pills button {
  height: 22px;
  padding: 0 6px;
  border-radius: 3.5px;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.enum-pills button:hover {
  color: var(--text-1);
}
.enum-pills button.active {
  background: var(--accent-bg-strong);
  color: #ebfcff;
  font-weight: 560;
  box-shadow: inset 0 0 0 1px var(--accent-border);
}
.enum-select-control {
  flex: 0 1 62%;
  min-width: 112px;
}
.config-bool {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0 9px;
  height: 26px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: #141c2c;
  color: var(--text-2);
}
.config-bool.active {
  background: var(--accent-bg);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.bool-indicator {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: 10.5px var(--mono);
  color: var(--text-3);
}
.bool-indicator i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4e5f78;
}
.config-bool.active .bool-indicator {
  color: var(--accent);
}
.config-bool.active .bool-indicator i {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}
.asset-param-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 5px 0 3px;
}
.asset-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.asset-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.3);
  color: #d6f9ff;
}
.asset-upload-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.asset-select {
  width: 100%;
}
.string-param-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
}
.string-param-input {
  flex: 1;
  min-width: 0;
  max-width: 170px;
  height: 26px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: #080c14;
  color: var(--text-1);
  font-size: 11.5px;
}
.string-param-input.mono {
  font: 11.5px var(--mono);
}
.string-param-input:focus {
  outline: none;
  border-color: var(--accent);
  background: #060910;
}
</style>
