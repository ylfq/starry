<script setup lang="ts">
/**
 * 通用材质级自定义 Uniform 实时控制列表（纯 props/emits）。
 * 统一复用于「3D 材质视窗」（侧栏折叠区 & 放大沉浸检视侧抽屉）与「场景预览检查器」
 * （着色器引用级 Uniform 覆盖 & 材质槽级 Uniform 覆盖）。
 */

import {
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureAssetFor,
  defaultTextureColorSpaceFor,
  isTextureUniformType,
  type MaterialUniformDef,
  type MaterialUniformValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import type { TextureAssetRecord } from '../../gpu/types'
import { laneType } from '../../math'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import { uniformTypeStyle } from '../../adapters/PortTypes'
import type { TextureAssetGroup } from '../../editor/scene/modelTextureCatalog'
import { axisLabel } from '../../editor/utils/ui'
import Icon from './Icon.vue'
import TextureUniformEditor, { type TextureAssetPresetMeta } from './TextureUniformEditor.vue'
import TypedValueEditor from './TypedValueEditor.vue'

/** 单条 Uniform 覆盖负载（与场景文档 `SceneUniformOverride` 结构对齐）。 */
export interface UniformControlOverride {
  readonly value: MaterialUniformValue
  readonly colorSpace?: TextureColorSpace | undefined
  readonly wrap?: TextureWrapMode | undefined
  readonly filter?: TextureFilterMode | undefined
}

const props = withDefaults(
  defineProps<{
    uniforms: readonly MaterialUniformDef[]
    /** 当前层级的覆盖字典（传入时支持显示覆盖徽章与单条还原按钮）。 */
    overrides?: Readonly<Record<string, UniformControlOverride>> | undefined
    /** 上一级继承覆盖字典（如材质槽继承着色器引用级覆盖）。 */
    inheritedOverrides?: Readonly<Record<string, UniformControlOverride>> | undefined
    assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
    /** 可选：优先展示在纹理下拉框顶部的分组资产（如场景模型提取的内置贴图）。 */
    assetGroups?: readonly TextureAssetGroup[] | undefined
    overrideBadgeLabel?: string
    compact?: boolean
  }>(),
  {
    overrideBadgeLabel: '已覆盖',
    compact: false,
  },
)

const emit = defineEmits<{
  'update-value': [uniformId: string, value: MaterialUniformValue, textureMeta?: TextureAssetPresetMeta]
  'update-texture-meta': [
    uniformId: string,
    patch: { colorSpace?: TextureColorSpace; wrap?: TextureWrapMode; filter?: TextureFilterMode },
  ]
  'upload-asset': [uniformId: string, record: TextureAssetRecord]
  'reset-one': [uniformId: string]
  finish: []
}>()

function hasDirectOverride(id: string): boolean {
  return Boolean(props.overrides && Object.hasOwn(props.overrides, id))
}

function hasInheritedOverride(id: string): boolean {
  return !hasDirectOverride(id) && Boolean(props.inheritedOverrides && Object.hasOwn(props.inheritedOverrides, id))
}

function effectiveValue(u: MaterialUniformDef): MaterialUniformValue {
  const direct = props.overrides?.[u.id]
  if (direct !== undefined) return direct.value
  const inherited = props.inheritedOverrides?.[u.id]
  if (inherited !== undefined) return inherited.value
  return u.value
}

function effectiveColorSpace(u: MaterialUniformDef): TextureColorSpace {
  const direct = props.overrides?.[u.id]?.colorSpace
  if (direct) return direct
  const inherited = props.inheritedOverrides?.[u.id]?.colorSpace
  if (inherited) return inherited
  return u.colorSpace ?? (isTextureUniformType(u.type) ? defaultTextureColorSpaceFor(u.type) : 'srgb')
}

function effectiveWrap(u: MaterialUniformDef): TextureWrapMode {
  const direct = props.overrides?.[u.id]?.wrap
  if (direct) return direct
  const inherited = props.inheritedOverrides?.[u.id]?.wrap
  if (inherited) return inherited
  return u.wrap ?? DEFAULT_TEXTURE_WRAP
}

function effectiveFilter(u: MaterialUniformDef): TextureFilterMode {
  const direct = props.overrides?.[u.id]?.filter
  if (direct) return direct
  const inherited = props.inheritedOverrides?.[u.id]?.filter
  if (inherited) return inherited
  return u.filter ?? DEFAULT_TEXTURE_FILTER
}

function tipFor(u: MaterialUniformDef, laneIndex?: number) {
  if (isTextureUniformType(u.type)) {
    const label = uniformTypeStyle(u.type).name
    return buildCustomPropertyTip({
      label: u.name,
      typeId: u.type,
      description: `配置${label}自定义输入「${u.name}」使用的纹理资源、色彩空间、过滤与边缘包裹方式`,
    })
  }
  const axis = laneIndex !== undefined ? axisLabel(laneIndex) : undefined
  const typeId = axis ? laneType(u.type) : u.type
  return buildCustomPropertyTip({
    label: axis ? `${u.name} · ${axis}` : u.name,
    typeId,
    description: axis
      ? `实时调节自定义输入「${u.name}」的 ${axis} 分量`
      : `实时调节自定义输入「${u.name}」的值（GPU 实时热更新）`,
  })
}
</script>

<template>
  <div class="uni-ctrl-list" :class="{ compact }">
    <div
      v-for="u in uniforms"
      :key="u.id"
      class="uni-ctrl-item"
      :class="{ 'is-overridden': hasDirectOverride(u.id) }"
    >
      <div class="uni-ctrl-head">
        <span
          v-tip="{
            text: uniformTypeStyle(u.type).name,
            badge: uniformTypeStyle(u.type).shader,
            accent: uniformTypeStyle(u.type).color,
          }"
          class="uni-ctrl-dot"
          :style="{ background: uniformTypeStyle(u.type).color }"
        />
        <code class="uni-ctrl-name" :title="u.name">{{ u.name }}</code>
        <code class="uni-ctrl-type">{{ uniformTypeStyle(u.type).short }}</code>
        <span v-if="hasDirectOverride(u.id)" class="uni-ctrl-badge is-direct">{{ overrideBadgeLabel }}</span>
        <span v-else-if="hasInheritedOverride(u.id)" class="uni-ctrl-badge is-inherited">继承覆盖</span>
        <button
          v-if="hasDirectOverride(u.id)"
          v-tip="'还原为继承/默认值'"
          type="button"
          class="uni-ctrl-reset"
          :aria-label="`还原 ${u.name}`"
          @click="emit('reset-one', u.id)"
        >
          <Icon name="reset" :size="11" />
        </button>
      </div>

      <TextureUniformEditor
        v-if="isTextureUniformType(u.type)"
        :asset-id="typeof effectiveValue(u) === 'string' ? String(effectiveValue(u)) : defaultTextureAssetFor(u.type)"
        :texture-type="u.type"
        :color-space="effectiveColorSpace(u)"
        :wrap="effectiveWrap(u)"
        :filter="effectiveFilter(u)"
        :label="u.name"
        :assets="assets"
        :extra-asset-groups="assetGroups"
        :tip="tipFor(u)"
        :compact="compact"
        @update:asset="(assetId, meta) => emit('update-value', u.id, assetId, meta)"
        @update:color-space="emit('update-texture-meta', u.id, { colorSpace: $event })"
        @update:wrap="emit('update-texture-meta', u.id, { wrap: $event })"
        @update:filter="emit('update-texture-meta', u.id, { filter: $event })"
        @upload-asset="emit('upload-asset', u.id, $event)"
        @finish="emit('finish')"
      />

      <TypedValueEditor
        v-else
        :type="u.type"
        :value="effectiveValue(u)"
        :label="u.name"
        value-label="当前值"
        :matrix-description="`调节自定义输入「${u.name}」的方阵元素`"
        :tip-of="laneIdx => tipFor(u, laneIdx)"
        @change="emit('update-value', u.id, $event)"
        @finish="emit('finish')"
      />
    </div>
  </div>
</template>

<style scoped>
.uni-ctrl-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.uni-ctrl-list.compact {
  gap: 6px;
}
.uni-ctrl-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 8px;
  border-radius: var(--radius-sm);
  background: rgba(14, 21, 35, 0.78);
  border: 1px solid var(--border);
}
.uni-ctrl-item.is-overridden {
  border-color: rgba(56, 232, 255, 0.34);
  background: rgba(14, 28, 44, 0.76);
}
.uni-ctrl-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.uni-ctrl-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  flex-shrink: 0;
}
.uni-ctrl-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 11px var(--mono);
  color: var(--text-1);
}
.uni-ctrl-type {
  flex-shrink: 0;
  font: 9.5px var(--mono);
  color: var(--text-3);
}
.uni-ctrl-badge {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 9.5px;
  font-weight: 560;
}
.uni-ctrl-badge.is-direct {
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.3);
  color: var(--accent);
}
.uni-ctrl-badge.is-inherited {
  background: rgba(148, 174, 214, 0.1);
  border: 1px solid rgba(148, 174, 214, 0.2);
  color: var(--text-2);
}
.uni-ctrl-reset {
  width: 20px;
  height: 20px;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  flex-shrink: 0;
}
.uni-ctrl-reset:hover {
  background: var(--raised);
  border-color: var(--border-strong);
  color: var(--text-1);
}
</style>
