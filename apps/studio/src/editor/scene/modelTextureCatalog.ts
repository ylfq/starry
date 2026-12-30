/**
 * 场景模型保留贴图的分组编目与着色器工作台共用列表生成器（纯函数、零 Vue 副作用）。
 * 供场景检查器（着色器引用/材质槽 Uniform 覆盖）与着色器工作台（材质定义/3D 预览抽屉）复用，
 * 自动按当前材质槽或关联引用置顶最相关的模型贴图，并附带通道语义、分辨率与 glTF 采样推荐配置。
 */

import type { TextureColorSpace, TextureFilterMode, TextureWrapMode } from '../../graph'
import {
  modelTextureRoleColor,
  modelTextureRoleLabel,
  slotAssignmentKey,
  suggestedUniformNameForRole,
  type ModelTextureRole,
  type SceneDocument,
  type SceneModelEntry,
  type SceneModelTextureEntry,
  type SceneModelTextureUsage,
} from '../../gpu/scene/SceneTypes'
import type { TextureAssetRecord } from '../../gpu/types'

/** 传给 `TextureUniformEditor` 下拉选择器的单条可选纹理资产项（可附带推荐采样器配置）。 */
export interface TextureAssetChoice {
  readonly id: string
  readonly label: string
  readonly badge?: string | undefined
  readonly description?: string | undefined
  readonly dotColor?: string | undefined
  readonly colorSpace?: TextureColorSpace | undefined
  readonly wrap?: TextureWrapMode | undefined
  readonly filter?: TextureFilterMode | undefined
}

/** 传给 `TextureUniformEditor` 的纹理资产分组（例如「当前材质槽贴图」「场景模型贴图」）。 */
export interface TextureAssetGroup {
  readonly label: string
  readonly options: readonly TextureAssetChoice[]
}

/** 展平后的单张场景模型贴图展示项（供场景检查器与着色器工作台列表渲染与一键引入）。 */
export interface SceneModelTextureCatalogItem {
  readonly assetId: string
  readonly name: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly colorSpace: TextureColorSpace
  readonly wrap: TextureWrapMode
  readonly filter: TextureFilterMode
  readonly modelId: string
  readonly modelName: string
  readonly roles: readonly ModelTextureRole[]
  readonly roleLabels: readonly string[]
  readonly primaryRole: ModelTextureRole
  readonly slotNames: readonly string[]
  readonly uvChannels: readonly number[]
  readonly suggestedUniformName: string
  readonly isFocusedSlot: boolean
  readonly record: TextureAssetRecord
}

function formatDims(width?: number, height?: number): string {
  return width !== undefined && height !== undefined ? `${width}×${height}` : ''
}

function resolveSlotNameMap(model: SceneModelEntry): Map<string, string> {
  return new Map(model.slots.map(s => [s.key, s.name]))
}

function collectFocusedSlotKeysForRef(scene: SceneDocument, refId: string): Set<string> {
  const keys = new Set<string>()
  for (const [sKey, assignedRef] of Object.entries(scene.slotAssignments)) {
    if (assignedRef === refId) keys.add(sKey)
  }
  return keys
}

function primaryRoleOf(usages: readonly SceneModelTextureUsage[]): ModelTextureRole {
  const priority: readonly ModelTextureRole[] = [
    'baseColor',
    'normal',
    'metallicRoughness',
    'roughness',
    'metalness',
    'occlusion',
    'emissive',
    'alpha',
    'bump',
  ]
  for (const p of priority) {
    if (usages.some(u => u.role === p)) return p
  }
  return usages[0]?.role ?? 'other'
}

/** 构造可直接传入 `TextureUniformEditor` 的场景模型贴图分组（仅适用于二维贴图 `texture2d`）。 */
export function buildSceneModelTextureGroups(
  scene: SceneDocument | null | undefined,
  options?: {
    readonly focusModelId?: string | undefined
    readonly focusSlotKey?: string | undefined
    readonly focusRefId?: string | undefined
  },
): TextureAssetGroup[] {
  if (!scene || scene.models.length === 0) return []

  const focusedChoices: TextureAssetChoice[] = []
  const focusedIds = new Set<string>()
  const otherChoices: TextureAssetChoice[] = []
  const otherIds = new Set<string>()

  const focusSlotKeys =
    options?.focusModelId && options?.focusSlotKey
      ? new Set([slotAssignmentKey(options.focusModelId, options.focusSlotKey)])
      : options?.focusRefId
        ? collectFocusedSlotKeysForRef(scene, options.focusRefId)
        : null

  for (const model of scene.models) {
    const textures = model.textures ?? []
    if (textures.length === 0) continue
    const slotNames = resolveSlotNameMap(model)

    for (const tex of textures) {
      const matchedUsages = focusSlotKeys
        ? tex.usages.filter(u => focusSlotKeys.has(slotAssignmentKey(model.id, u.slotKey)))
        : []

      if (matchedUsages.length > 0 && !focusedIds.has(tex.assetId)) {
        focusedIds.add(tex.assetId)
        const role = primaryRoleOf(matchedUsages)
        const roleList = [...new Set(matchedUsages.map(u => modelTextureRoleLabel(u.role)))]
        const firstUsage = matchedUsages[0]!
        const dims = formatDims(tex.width, tex.height)
        const spaceTag = firstUsage.colorSpace === 'linear' ? 'Linear' : 'sRGB'
        const uvPart = firstUsage.uvChannel && firstUsage.uvChannel > 0 ? ` · UV${firstUsage.uvChannel}` : ''
        const descParts = [
          options?.focusModelId ? undefined : model.name,
          dims || undefined,
          spaceTag + uvPart,
        ].filter(Boolean)
        focusedChoices.push({
          id: tex.assetId,
          label: tex.name,
          badge: roleList.join('/'),
          description: descParts.join(' · ') || undefined,
          dotColor: modelTextureRoleColor(role),
          colorSpace: firstUsage.colorSpace,
          wrap: firstUsage.wrap,
          filter: firstUsage.filter,
        })
        continue
      }

      if (focusedIds.has(tex.assetId) || otherIds.has(tex.assetId)) continue
      otherIds.add(tex.assetId)

      const role = primaryRoleOf(tex.usages)
      const roleList = [...new Set(tex.usages.map(u => modelTextureRoleLabel(u.role)))]
      const usedSlots = [...new Set(tex.usages.map(u => slotNames.get(u.slotKey) ?? u.slotKey))]
      const dims = formatDims(tex.width, tex.height)
      const spaceTag = tex.colorSpace === 'linear' ? 'Linear' : 'sRGB'
      const descParts = [
        model.name,
        usedSlots.length > 0 ? usedSlots.slice(0, 2).join(' / ') : undefined,
        dims || undefined,
        spaceTag,
      ].filter(Boolean)

      otherChoices.push({
        id: tex.assetId,
        label: tex.name,
        badge: roleList.length > 0 ? roleList.slice(0, 2).join('/') : '模型贴图',
        description: descParts.join(' · ') || undefined,
        dotColor: modelTextureRoleColor(role),
        colorSpace: tex.colorSpace,
        wrap: tex.wrap,
        filter: tex.filter,
      })
    }
  }

  const groups: TextureAssetGroup[] = []
  if (focusedChoices.length > 0) {
    groups.push({
      label: options?.focusSlotKey ? '当前材质槽贴图' : '关联材质槽贴图',
      options: focusedChoices,
    })
  }
  if (otherChoices.length > 0) {
    groups.push({
      label: focusedChoices.length > 0 ? '场景其他模型贴图' : '场景模型贴图',
      options: otherChoices,
    })
  }
  return groups
}

/** 汇总场景中全部保留的模型内置贴图清单（按关联槽位优先排序，并按 `assetId` 去重）。 */
export function collectSceneModelTextures(
  scene: SceneDocument | null | undefined,
  options?: {
    readonly focusModelId?: string | undefined
    readonly focusSlotKey?: string | undefined
    readonly focusRefId?: string | undefined
  },
): SceneModelTextureCatalogItem[] {
  if (!scene || scene.models.length === 0) return []

  const focusSlotKeys =
    options?.focusModelId && options?.focusSlotKey
      ? new Set([slotAssignmentKey(options.focusModelId, options.focusSlotKey)])
      : options?.focusRefId
        ? collectFocusedSlotKeysForRef(scene, options.focusRefId)
        : null

  const seen = new Set<string>()
  const focused: SceneModelTextureCatalogItem[] = []
  const others: SceneModelTextureCatalogItem[] = []

  const toItem = (
    model: SceneModelEntry,
    tex: SceneModelTextureEntry,
    slotNames: Map<string, string>,
    matchedUsages: readonly SceneModelTextureUsage[],
  ): SceneModelTextureCatalogItem => {
    const activeUsages = matchedUsages.length > 0 ? matchedUsages : tex.usages
    const roles = [...new Set(activeUsages.map(u => u.role))]
    const primaryRole = primaryRoleOf(activeUsages)
    const firstUsage = activeUsages[0]
    const colorSpace = firstUsage?.colorSpace ?? tex.colorSpace
    const wrap = firstUsage?.wrap ?? tex.wrap
    const filter = firstUsage?.filter ?? tex.filter
    const usedSlots = [...new Set(tex.usages.map(u => slotNames.get(u.slotKey) ?? u.slotKey))]
    const uvChannels = [...new Set(activeUsages.map(u => u.uvChannel ?? 0))].filter(ch => ch > 0)
    const sceneAsset = scene.assets?.[tex.assetId]
    return {
      assetId: tex.assetId,
      name: tex.name,
      ...(tex.width !== undefined ? { width: tex.width } : {}),
      ...(tex.height !== undefined ? { height: tex.height } : {}),
      colorSpace,
      wrap,
      filter,
      modelId: model.id,
      modelName: model.name,
      roles: roles.length > 0 ? roles : ['other'],
      roleLabels: roles.length > 0 ? roles.map(modelTextureRoleLabel) : ['模型贴图'],
      primaryRole,
      slotNames: usedSlots,
      uvChannels,
      suggestedUniformName: suggestedUniformNameForRole(primaryRole),
      isFocusedSlot: matchedUsages.length > 0,
      record: {
        name: sceneAsset?.name ?? tex.name,
        ...(tex.width !== undefined ? { width: tex.width } : {}),
        ...(tex.height !== undefined ? { height: tex.height } : {}),
        flipY: sceneAsset?.flipY ?? false,
      },
    }
  }

  for (const model of scene.models) {
    const textures = model.textures ?? []
    if (textures.length === 0) continue
    const slotNames = resolveSlotNameMap(model)
    for (const tex of textures) {
      if (seen.has(tex.assetId)) continue
      seen.add(tex.assetId)
      const matched = focusSlotKeys
        ? tex.usages.filter(u => focusSlotKeys.has(slotAssignmentKey(model.id, u.slotKey)))
        : []
      const item = toItem(model, tex, slotNames, matched)
      if (item.isFocusedSlot) focused.push(item)
      else others.push(item)
    }
  }

  return [...focused, ...others]
}

/** 统计场景内全部模型保留贴图去重总数。 */
export function countSceneModelTextures(scene: SceneDocument | null | undefined): number {
  if (!scene) return 0
  const ids = new Set<string>()
  for (const m of scene.models) {
    for (const t of m.textures ?? []) ids.add(t.assetId)
  }
  return ids.size
}
