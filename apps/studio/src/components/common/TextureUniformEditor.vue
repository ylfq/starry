<script setup lang="ts">
/**
 * 通用纹理 Uniform（`texture2d` / `textureCube` / `texture3d` / `texture2dArray`）资产选择、本地上传与采样器配置编辑器（纯 props/emits）。
 * 复用于「材质定义」面板、「3D 材质视窗」Uniform 控制区以及「场景预览」Uniform 覆盖区。
 */

import { vPortTip, type PortTipContent } from '@starry/node-canvas'
import { computed, ref } from 'vue'
import {
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureAssetFor,
  defaultTextureColorSpaceFor,
  isTextureColorSpace,
  isTextureFilterMode,
  isTextureWrapMode,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
  type UniformTextureType,
} from '../../graph'
import { builtinTextureAssetsFor, type TextureAssetRecord } from '../../gpu/types'
import { TEXTURE_PORT_STYLES } from '../../adapters/PortTypes'
import type { TextureAssetChoice, TextureAssetGroup } from '../../editor/scene/modelTextureCatalog'
import { loadImageAssetFile, loadMultiImageArrayAsset } from '../../editor/utils/imageAssetLoader'
import Icon from './Icon.vue'
import StudioSelect, { type StudioSelectGroup } from './StudioSelect.vue'

/** 选中带采样器推荐配置的贴图（如模型内置贴图）时随 `update:asset` 一并回传的建议配置。 */
export interface TextureAssetPresetMeta {
  readonly colorSpace?: TextureColorSpace | undefined
  readonly wrap?: TextureWrapMode | undefined
  readonly filter?: TextureFilterMode | undefined
}

const props = withDefaults(
  defineProps<{
    assetId: string
    textureType?: UniformTextureType | undefined
    colorSpace?: TextureColorSpace | undefined
    wrap?: TextureWrapMode | undefined
    filter?: TextureFilterMode | undefined
    label: string
    assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
    /** 可选：前置优先展示的分组纹理（如场景模型提取的内置贴图，仅用于 `texture2d`）。 */
    extraAssetGroups?: readonly TextureAssetGroup[] | undefined
    tip?: PortTipContent | undefined
    compact?: boolean
  }>(),
  {
    textureType: 'texture2d',
    compact: false,
  },
)

const emit = defineEmits<{
  'update:asset': [assetId: string, presetMeta?: TextureAssetPresetMeta]
  'update:colorSpace': [colorSpace: TextureColorSpace]
  'update:wrap': [wrap: TextureWrapMode]
  'update:filter': [filter: TextureFilterMode]
  'upload-asset': [record: TextureAssetRecord]
  finish: []
}>()

const fileInput = ref<HTMLInputElement>()

const effectiveType = computed<UniformTextureType>(() => props.textureType ?? 'texture2d')
const effectiveAssetId = computed(() => props.assetId || defaultTextureAssetFor(effectiveType.value))
const effectiveColorSpace = computed<TextureColorSpace>(() =>
  isTextureColorSpace(props.colorSpace)
    ? props.colorSpace
    : defaultTextureColorSpaceFor(effectiveType.value),
)
const effectiveWrap = computed<TextureWrapMode>(() =>
  isTextureWrapMode(props.wrap) ? props.wrap : DEFAULT_TEXTURE_WRAP,
)
const effectiveFilter = computed<TextureFilterMode>(() =>
  isTextureFilterMode(props.filter) ? props.filter : DEFAULT_TEXTURE_FILTER,
)

const showWrapControl = computed(() => effectiveType.value !== 'textureCube')
const allowMultipleUpload = computed(() => effectiveType.value === 'texture2dArray')

const uploadButtonTip = computed(() => {
  switch (effectiveType.value) {
    case 'textureCube':
      return '上传等距柱状全景图（2:1）或 6:1 横向立方体条带（自动投影至 6 面）'
    case 'texture3d':
      return '上传横向切片条带或方形瓦片图集（自动切分为 3D 体纹理）'
    case 'texture2dArray':
      return '可同时多选多张图片（自动拼为纹理数组）或上传单张横向/2×2 瓦片图集'
    default:
      return '上传本地 PNG / JPG / WebP 二维贴图'
  }
})

const extraChoiceById = computed(() => {
  const map = new Map<string, TextureAssetChoice>()
  if (effectiveType.value !== 'texture2d') return map
  for (const grp of props.extraAssetGroups ?? []) {
    for (const opt of grp.options) {
      if (!map.has(opt.id)) map.set(opt.id, opt)
    }
  }
  return map
})

const assetSelectGroups = computed<readonly StudioSelectGroup[]>(() => {
  const groups: StudioSelectGroup[] = []
  const listedIds = new Set<string>()

  if (effectiveType.value === 'texture2d') {
    for (const grp of props.extraAssetGroups ?? []) {
      if (grp.options.length === 0) continue
      const opts = grp.options.map(opt => {
        listedIds.add(opt.id)
        return {
          value: opt.id,
          label: opt.label,
          ...(opt.badge !== undefined ? { badge: opt.badge } : {}),
          ...(opt.description !== undefined ? { description: opt.description } : {}),
          ...(opt.dotColor !== undefined ? { dotColor: opt.dotColor } : {}),
        }
      })
      groups.push({ label: grp.label, options: opts })
    }
  }

  const imported = Object.entries(props.assets ?? {})
    .filter(([id]) => !listedIds.has(id))
    .map(([id, rec]) => {
      const dimText =
        rec.layers !== undefined
          ? `${rec.layers}层`
          : rec.width !== undefined && rec.height !== undefined
            ? `${rec.width}×${rec.height}`
            : undefined
      return {
        value: id,
        label: rec.name,
        ...(dimText !== undefined ? { badge: dimText } : {}),
        dotColor: '#38e8ff',
      }
    })
  if (imported.length > 0) {
    groups.push({ label: '已导入贴图', options: imported })
  }
  const builtins = builtinTextureAssetsFor(effectiveType.value)
  const accent = TEXTURE_PORT_STYLES[effectiveType.value].color
  groups.push({
    label: `内置 · ${TEXTURE_PORT_STYLES[effectiveType.value].name}`,
    options: builtins.map(opt => ({
      value: opt.id,
      label: opt.label,
      dotColor: accent,
    })),
  })
  return groups
})

const totalAssetOptionCount = computed(() =>
  assetSelectGroups.value.reduce((sum, grp) => sum + grp.options.length, 0),
)

const colorSpaceOptions: readonly { value: TextureColorSpace; label: string }[] = [
  { value: 'srgb', label: 'sRGB' },
  { value: 'linear', label: 'Linear' },
]

const wrapOptions: readonly { value: TextureWrapMode; label: string }[] = [
  { value: 'repeat', label: '重复' },
  { value: 'mirror', label: '镜像' },
  { value: 'clamp', label: '拉伸' },
]

const filterOptions: readonly { value: TextureFilterMode; label: string }[] = [
  { value: 'linear', label: '线性' },
  { value: 'nearest', label: '邻近' },
]

function onSelectAsset(nextId: string): void {
  if (nextId === effectiveAssetId.value) return
  const preset = extraChoiceById.value.get(nextId)
  const meta: TextureAssetPresetMeta | undefined =
    preset && (preset.colorSpace || preset.wrap || preset.filter)
      ? {
          ...(preset.colorSpace !== undefined ? { colorSpace: preset.colorSpace } : {}),
          ...(preset.wrap !== undefined ? { wrap: preset.wrap } : {}),
          ...(preset.filter !== undefined ? { filter: preset.filter } : {}),
        }
      : undefined
  emit('update:asset', nextId, meta)
  emit('finish')
}

function onSelectColorSpace(next: TextureColorSpace): void {
  if (next === effectiveColorSpace.value) return
  emit('update:colorSpace', next)
  emit('finish')
}

function onSelectWrap(next: TextureWrapMode): void {
  if (next === effectiveWrap.value) return
  emit('update:wrap', next)
  emit('finish')
}

function onSelectFilter(next: TextureFilterMode): void {
  if (next === effectiveFilter.value) return
  emit('update:filter', next)
  emit('finish')
}

async function onFileChosen(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length === 0) return
  const record =
    allowMultipleUpload.value && files.length > 1
      ? await loadMultiImageArrayAsset(files)
      : await loadImageAssetFile(files[0]!)
  if (!record) return
  emit('upload-asset', record)
  emit('finish')
}
</script>

<template>
  <div v-port-tip="tip" class="tex-uni-editor" :class="{ compact }">
    <div class="tex-uni-asset-row">
      <StudioSelect
        class="tex-uni-select"
        :model-value="effectiveAssetId"
        :groups="assetSelectGroups"
        :size="compact ? 'xs' : 'sm'"
        :aria-label="`${label} 纹理资源`"
        :menu-min-width="244"
        :searchable="totalAssetOptionCount > 8"
        search-placeholder="搜索贴图资源…"
        @change="onSelectAsset"
      />
      <button
        v-tip="uploadButtonTip"
        type="button"
        class="tex-uni-upload-btn"
        :aria-label="`为 ${label} 上传图片`"
        @click="fileInput?.click()"
      >
        <Icon name="folder" :size="11.5" />
        <span>{{ allowMultipleUpload ? '多图' : '上传' }}</span>
      </button>
      <input
        ref="fileInput"
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        :multiple="allowMultipleUpload"
        @change="onFileChosen"
      />
    </div>

    <div class="tex-uni-sampler-grid">
      <div class="tex-uni-seg-field">
        <span class="tex-uni-seg-label">色彩空间</span>
        <div class="tex-uni-pills" role="group" :aria-label="`${label} 色彩空间`">
          <button
            v-for="opt in colorSpaceOptions"
            :key="opt.value"
            type="button"
            :class="{ active: effectiveColorSpace === opt.value }"
            :aria-pressed="effectiveColorSpace === opt.value"
            @click="onSelectColorSpace(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <div class="tex-uni-seg-field">
        <span class="tex-uni-seg-label">过滤方式</span>
        <div class="tex-uni-pills" role="group" :aria-label="`${label} 过滤方式`">
          <button
            v-for="opt in filterOptions"
            :key="opt.value"
            type="button"
            :class="{ active: effectiveFilter === opt.value }"
            :aria-pressed="effectiveFilter === opt.value"
            @click="onSelectFilter(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <div v-if="showWrapControl" class="tex-uni-seg-field">
        <span class="tex-uni-seg-label">边缘包裹</span>
        <div class="tex-uni-pills" role="group" :aria-label="`${label} 边缘包裹`">
          <button
            v-for="opt in wrapOptions"
            :key="opt.value"
            type="button"
            :class="{ active: effectiveWrap === opt.value }"
            :aria-pressed="effectiveWrap === opt.value"
            @click="onSelectWrap(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tex-uni-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tex-uni-editor.compact {
  gap: 5px;
}
.tex-uni-asset-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.tex-uni-select {
  flex: 1;
  min-width: 0;
}
.tex-uni-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 11px;
  flex-shrink: 0;
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.3);
  color: #d6f9ff;
}
.compact .tex-uni-upload-btn {
  height: 22px;
  padding: 0 7px;
  font-size: 10.5px;
}
.tex-uni-upload-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.tex-uni-sampler-grid {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.tex-uni-seg-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tex-uni-seg-label {
  font-size: 10.5px;
  color: var(--text-2);
  flex-shrink: 0;
}
.tex-uni-pills {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 2px;
  padding: 2px;
  border-radius: 4px;
  background: #070a10;
  border: 1px solid var(--border);
  flex: 0 1 68%;
  min-width: 118px;
}
.tex-uni-pills button {
  height: 20px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 10.5px;
  color: var(--text-2);
  white-space: nowrap;
}
.tex-uni-pills button:hover {
  color: var(--text-1);
}
.tex-uni-pills button.active {
  background: var(--accent-bg-strong);
  color: #ebfcff;
  font-weight: 560;
  box-shadow: inset 0 0 0 1px var(--accent-border);
}
</style>
