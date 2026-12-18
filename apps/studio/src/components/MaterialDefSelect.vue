<script setup lang="ts">
/**
 * 材质预定义项（Uniform / Attribute）共享下拉选择控件。
 * 统一渲染自定义项与 Three.js 内置分组选项，复用于画布节点内联控件与右侧检查器；
 * 根节点为原生 `<select>`，`class` 与 `aria-label` 等属性自动透传至根节点。
 */

import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_UNIFORM_GROUPS,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../graph'
import { portTypes } from '../editor/PortTypes'

withDefaults(
  defineProps<{
    kind: 'uniform' | 'attribute'
    modelValue: string
    customUniforms?: readonly MaterialUniformDef[] | undefined
    customAttributes?: readonly MaterialAttributeDef[] | undefined
    /** 为真时采用画布节点内联紧凑文案（省略内置说明，仅显示类型简称）。 */
    compact?: boolean
  }>(),
  {
    compact: false,
  },
)

const emit = defineEmits<{
  change: [refId: string]
}>()

function onSelectChange(event: Event): void {
  const select = event.currentTarget
  if (select instanceof HTMLSelectElement) {
    emit('change', select.value)
  }
}
</script>

<template>
  <select :value="modelValue" @change="onSelectChange">
    <option v-if="!modelValue" value="">
      {{ compact ? `— 选择 ${kind === 'uniform' ? 'Uniform' : 'Attribute'} —` : '— 请选择 —' }}
    </option>

    <template v-if="kind === 'uniform'">
      <optgroup v-if="customUniforms && customUniforms.length" label="自定义 Uniform">
        <option v-for="def in customUniforms" :key="def.id" :value="def.id">
          {{ def.name }} · {{ compact ? portTypes[def.type].short : portTypes[def.type].shader }}
        </option>
      </optgroup>
      <optgroup v-for="grp in BUILTIN_UNIFORM_GROUPS" :key="grp.label" :label="grp.label">
        <option v-for="def in grp.items" :key="def.id" :value="def.id">
          {{
            compact
              ? `${def.name} · ${portTypes[def.type].short}`
              : `${def.name} · ${portTypes[def.type].shader}（${def.description}）`
          }}
        </option>
      </optgroup>
    </template>

    <template v-else>
      <optgroup v-if="customAttributes && customAttributes.length" label="自定义 Attribute">
        <option v-for="def in customAttributes" :key="def.id" :value="def.id">
          {{ def.name }} · {{ compact ? portTypes[def.type].short : portTypes[def.type].shader }}
        </option>
      </optgroup>
      <optgroup label="内置 · 网格顶点属性">
        <option v-for="def in BUILTIN_MATERIAL_ATTRIBUTES" :key="def.id" :value="def.id">
          {{
            compact
              ? `${def.name} · ${portTypes[def.type].short}`
              : `${def.name} · ${portTypes[def.type].shader}（${def.description}）`
          }}
        </option>
      </optgroup>
    </template>
  </select>
</template>
