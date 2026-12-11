<script setup lang="ts">
/**
 * 节点属性检查器面板。
 * 展示当前选中节点的身份信息、泛型签名说明、维度/标量或目标签名切换器、参数列表及节点删除操作。
 */

import { computed } from 'vue'
import {
  definitionOf,
  formatSignature,
  nodeEn,
  nodeLabel,
  nodeSignature,
  paramsOf,
  signaturePivot,
  type GNode,
  type ParamValue,
} from '../graph'
import { typeTraits, type ScalarType, type Width } from '../math'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import type { DrivenParamState } from '../editor/DrivenValues'
import { buildSelectableSignatures, buildVectorControls } from '../editor/VectorControlModel'
import Icon from './Icon.vue'
import InspectorParamItem from './InspectorParamItem.vue'

const props = defineProps<{
  current: GNode | undefined
  selectedCount: number
  drivenInputs: ReadonlySet<string>
  drivenStates: ReadonlyMap<string, DrivenParamState>
  compatibleSignatures: ReadonlySet<string>
}>()

const emit = defineEmits<{
  edit: [id: string, key: string, value: ParamValue]
  'change-signature': [id: string, signatureId: string]
  finish: []
  reset: []
  remove: []
}>()

const activeParams = computed(() => (props.current ? paramsOf(props.current) : []))
const activeSig = computed(() => (props.current ? nodeSignature(props.current) : undefined))
const activeSignatureText = computed(() => (activeSig.value ? formatSignature(activeSig.value) : ''))

const genericClauses = computed<readonly string[]>(() => {
  const node = props.current
  if (!node) return []
  const def = definitionOf(node.kind)
  if (!def.isPolymorphic || !def.overloadable) return []
  return def.scheme.clauses.map(clause => wgslSolver.formatClause(clause))
})

const vectorControls = computed(() =>
  buildVectorControls(props.current, activeSig.value, props.compatibleSignatures),
)

const selectableSignatures = computed(() =>
  buildSelectableSignatures(props.current, vectorControls.value !== null, props.compatibleSignatures),
)

const description = computed(() => {
  const node = props.current
  if (!node) return ''
  const def = definitionOf(node.kind)
  return def.description || (genericClauses.value.length > 0 ? '' : def.library ? activeSignatureText.value : '')
})

function changeSignature(event: Event): void {
  const select = event.currentTarget
  if (props.current && select instanceof HTMLSelectElement) {
    emit('change-signature', props.current.id, select.value)
  }
}

function selectVectorWidth(width: 1 | Width): void {
  const node = props.current
  const active = activeSig.value
  const ctrl = vectorControls.value
  if (!node || !active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentScalar = pivot ? typeTraits(pivot).scalar : 'scalar'
  const nextId = ctrl.findSignature(width, currentScalar)
  if (nextId) emit('change-signature', node.id, nextId)
}

function selectVectorScalar(scalar: ScalarType): void {
  const node = props.current
  const active = activeSig.value
  const ctrl = vectorControls.value
  if (!node || !active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentWidth = pivot ? typeTraits(pivot).width : 2
  const nextId = ctrl.findSignature(currentWidth, scalar)
  if (nextId) emit('change-signature', node.id, nextId)
}
</script>

<template>
  <section class="properties">
    <header class="sub-head">
      <div class="title-pair">
        <div class="eyebrow">INSPECTOR</div>
        <h2>节点属性</h2>
      </div>
      <Icon name="sliders" :size="17" class="muted" />
    </header>
    <template v-if="current">
      <div v-if="selectedCount > 1" class="multi-select-banner">
        <span>已框选 {{ selectedCount }} 个节点</span>
        <button type="button" @click="emit('remove')">删除所选</button>
      </div>
      <div class="selected-node">
        <span class="selected-icon kind-icon" :style="{ '--node-color': definitionOf(current.kind).color }">
          <Icon :name="definitionOf(current.kind).icon ?? current.kind" :size="20" />
        </span>
        <div>
          <strong>{{ nodeLabel(current) }}</strong>
          <small>{{ nodeEn(current) }}</small>
        </div>
        <span class="selected-id">{{ definitionOf(current.kind).group }}</span>
      </div>
      <p v-if="description" class="node-description">{{ description }}</p>
      <div v-if="genericClauses.length" class="type-inference-box">
        <div class="type-inference-row" :class="{ multiline: genericClauses.length > 1 }">
          <span>泛型签名</span>
          <div class="type-clause-list">
            <code v-for="(clause, idx) in genericClauses" :key="idx" class="domain-code">{{ clause }}</code>
          </div>
        </div>
      </div>
      <div v-if="vectorControls" class="nt-controls" role="group" aria-label="向量聚合类型参数">
        <div v-if="vectorControls.widths.length" class="nt-row">
          <span>维度 N</span>
          <div class="nt-pills">
            <button
              v-for="item in vectorControls.widths"
              :key="item.value"
              type="button"
              :class="{ active: item.active }"
              :disabled="item.disabled"
              :aria-pressed="item.active"
              @click="selectVectorWidth(item.value)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
        <div v-if="vectorControls.scalars.length" class="nt-row">
          <span>类型 T</span>
          <div class="nt-pills">
            <button
              v-for="item in vectorControls.scalars"
              :key="item.value"
              type="button"
              :class="{ active: item.active }"
              :disabled="item.disabled"
              :aria-pressed="item.active"
              @click="selectVectorScalar(item.value)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
      </div>
      <label v-else-if="selectableSignatures.length" class="signature-line">
        <span>目标类型</span>
        <select :value="activeSig?.id" aria-label="目标类型" @change="changeSignature">
          <option v-for="sig in selectableSignatures" :key="sig.id" :value="sig.id" :disabled="sig.disabled">
            {{ sig.label }}
          </option>
        </select>
      </label>
      <template v-if="activeParams.length">
        <div class="param-title">
          <strong>参数</strong>
          <button class="reset" title="恢复默认参数" @click="emit('reset')">
            <Icon name="reset" :size="12" />
            重置
          </button>
        </div>
        <div class="blender-param-list">
          <InspectorParamItem
            v-for="field in activeParams"
            :key="current.id + ':' + (current.signature ?? '') + ':' + field.key"
            :param="field"
            :value="current.params[field.key]"
            :driven="drivenInputs.has(field.key)"
            :driven-state="drivenStates.get(field.key)"
            @edit="emit('edit', current.id, field.key, $event)"
            @finish="emit('finish')"
          />
        </div>
      </template>
      <div v-else-if="current.kind === 'output'" class="output-note">
        <Icon name="link" :size="15" />
        {{ drivenInputs.size > 0 ? '已连接到材质预览' : '连接颜色或强度以显示纹理' }}
      </div>
      <button v-if="current.kind !== 'output'" class="remove-node" @click="emit('remove')">
        <Icon name="trash" :size="13" />
        删除节点
      </button>
    </template>
    <p v-else class="empty-text">选择画布中的节点以查看参数。</p>
  </section>
</template>
