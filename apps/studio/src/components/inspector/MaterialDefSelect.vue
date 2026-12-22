<script setup lang="ts">
/**
 * 材质预定义项（Uniform / Attribute）共享下拉选择控件。
 * 基于 `StudioSelect` 统一渲染自定义项与 Three.js 内置分组选项（含类型色点、WGSL 类型徽章与内置语义说明），
 * 复用于画布节点内联控件与右侧检查器；`class` 与 `aria-label` 等属性自动透传至触发器根节点。
 */

import { computed } from 'vue'
import {
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_UNIFORM_GROUPS,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../../graph'
import { portTypes } from '../../adapters/PortTypes'
import StudioSelect, { type StudioSelectGroup } from '../common/StudioSelect.vue'

const props = withDefaults(
  defineProps<{
    kind: 'uniform' | 'attribute'
    modelValue: string
    customUniforms?: readonly MaterialUniformDef[] | undefined
    customAttributes?: readonly MaterialAttributeDef[] | undefined
    /** 为真时采用画布节点内联紧凑形态（22px 高度、类型简称徽章）。 */
    compact?: boolean
    ariaLabel?: string | undefined
  }>(),
  {
    compact: false,
  },
)

const emit = defineEmits<{
  change: [refId: string]
}>()

const groups = computed<readonly StudioSelectGroup[]>(() => {
  if (props.kind === 'uniform') {
    const out: StudioSelectGroup[] = []
    if (props.customUniforms && props.customUniforms.length > 0) {
      out.push({
        label: '自定义 Uniform',
        options: props.customUniforms.map(def => ({
          value: def.id,
          label: def.name,
          badge: props.compact ? portTypes[def.type].short : portTypes[def.type].shader,
          dotColor: portTypes[def.type].color,
        })),
      })
    }
    for (const grp of BUILTIN_UNIFORM_GROUPS) {
      out.push({
        label: grp.label,
        options: grp.items.map(def => ({
          value: def.id,
          label: def.name,
          badge: props.compact ? portTypes[def.type].short : portTypes[def.type].shader,
          description: def.description,
          dotColor: portTypes[def.type].color,
        })),
      })
    }
    return out
  }

  const out: StudioSelectGroup[] = []
  if (props.customAttributes && props.customAttributes.length > 0) {
    out.push({
      label: '自定义 Attribute',
      options: props.customAttributes.map(def => ({
        value: def.id,
        label: def.name,
        badge: props.compact ? portTypes[def.type].short : portTypes[def.type].shader,
        dotColor: portTypes[def.type].color,
      })),
    })
  }
  out.push({
    label: '内置 · 网格顶点属性',
    options: BUILTIN_MATERIAL_ATTRIBUTES.map(def => ({
      value: def.id,
      label: def.name,
      badge: props.compact ? portTypes[def.type].short : portTypes[def.type].shader,
      description: def.description,
      dotColor: portTypes[def.type].color,
    })),
  })
  return out
})

const placeholder = computed(() =>
  props.compact ? `选择 ${props.kind === 'uniform' ? 'Uniform' : 'Attribute'}` : '请选择…',
)
</script>

<template>
  <StudioSelect
    :model-value="modelValue"
    :groups="groups"
    :placeholder="placeholder"
    :aria-label="ariaLabel ?? (kind === 'uniform' ? '选择 Uniform' : '选择 Attribute')"
    :size="compact ? 'xs' : 'sm'"
    :warning="!modelValue"
    :align="compact ? 'left' : 'right'"
    :menu-min-width="compact ? 248 : 268"
    :search-placeholder="kind === 'uniform' ? '搜索 Uniform 名称或说明…' : '搜索 Attribute 名称或说明…'"
    mono
    searchable
    @change="emit('change', $event)"
  />
</template>
