<script setup lang="ts">
/**
 * 节点属性检查器的多态签名选择器（纯 props/emits）。
 * 对 `vecN<T>` / `T | vecN<T>` 节点渲染「维度 N × 标量 T」独立药丸切换器；
 * 对其余可切换签名节点（变换空间、噪声维度、方阵维度等）渲染下拉选择器。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed } from 'vue'
import { isMathPortType, signaturePivot, type GNode, type NodeSignature } from '../../graph'
import { typeTraits, type ScalarType, type Width } from '../../math'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import { buildSelectableSignatures, buildVectorControls } from '../../editor/inspector/VectorControlModel'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'

const props = defineProps<{
  node: GNode
  activeSig: NodeSignature | undefined
  compatibleSignatures: ReadonlySet<string>
}>()

const emit = defineEmits<{
  change: [signatureId: string]
}>()

const vectorControls = computed(() =>
  buildVectorControls(props.node, props.activeSig, props.compatibleSignatures),
)

const selectableSignatures = computed(() =>
  buildSelectableSignatures(props.node, vectorControls.value !== null, props.compatibleSignatures),
)

const overloadSelectOptions = computed<readonly StudioSelectOption[]>(() =>
  selectableSignatures.value.map(sig => ({
    value: sig.id,
    label: sig.label,
    disabled: sig.disabled,
  })),
)

const widthControlTip = buildCustomPropertyTip({
  label: '维度 N',
  codeLabel: 'GenDim',
  color: '#38E8FF',
  description: '切换当前多态节点的标量或向量维度 N（1 维标量或 2 / 3 / 4 维向量），已连线约束下不兼容的维度自动禁用',
})

const scalarControlTip = buildCustomPropertyTip({
  label: '标量 T',
  codeLabel: 'Scalar',
  color: '#A78BFA',
  description: '切换当前多态节点的元素标量类型 T（f32 / i32 / u32 / bool），已连线约束下不兼容的类型自动禁用',
})

const overloadSelectTip = buildCustomPropertyTip({
  label: '目标重载',
  codeLabel: 'overload',
  color: '#38E8FF',
  description: '在当前连线兼容的候选具体 WGSL 函数签名重载之间手动切换',
})

function selectVectorWidth(width: 1 | Width): void {
  const active = props.activeSig
  const ctrl = vectorControls.value
  if (!active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentScalar = pivot && isMathPortType(pivot) ? typeTraits(pivot).scalar : 'scalar'
  const nextId = ctrl.findSignature(width, currentScalar)
  if (nextId) emit('change', nextId)
}

function selectVectorScalar(scalar: ScalarType): void {
  const active = props.activeSig
  const ctrl = vectorControls.value
  if (!active || !ctrl) return
  const pivot = signaturePivot(active)
  const currentWidth = pivot && isMathPortType(pivot) ? typeTraits(pivot).width : 2
  const nextId = ctrl.findSignature(currentWidth, scalar)
  if (nextId) emit('change', nextId)
}
</script>

<template>
  <div v-if="vectorControls" class="nt-controls" role="group" aria-label="向量聚合类型参数">
    <div v-if="vectorControls.widths.length" v-port-tip="widthControlTip" class="nt-row">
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
    <div v-if="vectorControls.scalars.length" v-port-tip="scalarControlTip" class="nt-row">
      <span>标量 T</span>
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
  <div v-else-if="selectableSignatures.length" v-port-tip="overloadSelectTip" class="signature-line">
    <span>目标重载</span>
    <StudioSelect
      class="signature-select-control"
      :model-value="activeSig?.id ?? ''"
      :options="overloadSelectOptions"
      aria-label="目标类型"
      align="right"
      :menu-min-width="220"
      :searchable="overloadSelectOptions.length > 8"
      search-placeholder="筛选签名重载…"
      mono
      @change="emit('change', $event)"
    />
  </div>
</template>

<style scoped>
.signature-select-control {
  flex: 0 1 68%;
  min-width: 132px;
}
</style>
