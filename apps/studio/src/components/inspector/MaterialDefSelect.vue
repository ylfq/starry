<script setup lang="ts">
/**
 * 材质自定义项（自定义输入 / 自定义几何属性）共享下拉选择控件。
 * 基于 `StudioSelect` 统一渲染用户在「材质定义」中创建的自定义项（含类型色点与 WGSL/贴图类型徽章），
 * 复用于画布节点内联控件与右侧检查器；`class` 与 `aria-label` 等属性自动透传至触发器根节点。
 */

import { computed } from 'vue'
import type { MaterialAttributeDef, MaterialUniformDef } from '../../graph'
import { portTypes, uniformTypeStyle } from '../../adapters/PortTypes'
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

const hasOptions = computed(() =>
  props.kind === 'uniform'
    ? Boolean(props.customUniforms && props.customUniforms.length > 0)
    : Boolean(props.customAttributes && props.customAttributes.length > 0),
)

const groups = computed<readonly StudioSelectGroup[]>(() => {
  if (props.kind === 'uniform') {
    if (!props.customUniforms || props.customUniforms.length === 0) return []
    return [
      {
        label: '自定义输入',
        options: props.customUniforms.map(def => {
          const style = uniformTypeStyle(def.type)
          return {
            value: def.id,
            label: def.name,
            badge: props.compact ? style.short : style.shader,
            dotColor: style.color,
          }
        }),
      },
    ]
  }

  if (!props.customAttributes || props.customAttributes.length === 0) return []
  return [
    {
      label: '自定义几何属性',
      options: props.customAttributes.map(def => ({
        value: def.id,
        label: def.name,
        badge: props.compact ? portTypes[def.type].short : portTypes[def.type].shader,
        dotColor: portTypes[def.type].color,
      })),
    },
  ]
})

const placeholder = computed(() => {
  if (!hasOptions.value) {
    return props.kind === 'uniform' ? '尚未定义自定义输入' : '尚未定义自定义几何属性'
  }
  return props.compact
    ? props.kind === 'uniform'
      ? '选择自定义输入'
      : '选择自定义几何属性'
    : '请选择…'
})
</script>

<template>
  <StudioSelect
    :model-value="modelValue"
    :groups="groups"
    :placeholder="placeholder"
    :aria-label="ariaLabel ?? (kind === 'uniform' ? '选择自定义输入' : '选择自定义几何属性')"
    :size="compact ? 'xs' : 'sm'"
    :warning="!modelValue"
    :align="compact ? 'left' : 'right'"
    :menu-min-width="compact ? 228 : 248"
    :searchable="hasOptions"
    :search-placeholder="kind === 'uniform' ? '搜索自定义输入名称…' : '搜索自定义几何属性名称…'"
    mono
    @change="emit('change', $event)"
  />
</template>
