/**
 * 3D 预览场景文档与运行时状态零依赖公共契约（不导入 Three.js 或 Vue）。
 * 供 `gpu/scene/`、`editor/scene/` 与 `components/scene/` 共享，遵循分层依赖边界。
 */

import {
  adaptUniformValueForType,
  cloneMaterialUniformDef,
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureColorSpaceFor,
  isTextureColorSpace,
  isTextureFilterMode,
  isTextureUniformType,
  isTextureWrapMode,
  type MaterialUniformDef,
  type MaterialUniformValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import type { TextureAssetRecord } from '../types'

/** 场景内对某条自定义 Uniform 的覆盖配置（支持 19 种 WGSL 数值/方阵类型与 4 种 WebGPU 纹理类型）。 */
export interface SceneUniformOverride {
  value: MaterialUniformValue
  colorSpace?: TextureColorSpace | undefined
  wrap?: TextureWrapMode | undefined
  filter?: TextureFilterMode | undefined
}

/** 场景中单个模型的空间变换（位置、欧拉角弧度、统一缩放）。 */
export interface SceneTransform {
  position: [number, number, number]
  rotation: [number, number, number]
  scale: number
}

/** 缓存于场景文档中的模型材质槽描述（即使模型 Blob 缺失仍可显示大纲与分配关系）。 */
export interface SceneMaterialSlot {
  /** `m{glTF 材质索引}` 或 `m_default`（未声明材质的图元）。 */
  key: string
  name: string
}

/** 缓存于场景文档中的单个网格图元描述。 */
export interface SceneMeshEntry {
  /** `节点层级路径#图元序号`。 */
  path: string
  name: string
  slotKey: string
}

/** 从 glTF / GLB 模型材质中提取的贴图语义通道类型。 */
export type ModelTextureRole =
  | 'baseColor'
  | 'normal'
  | 'metallicRoughness'
  | 'roughness'
  | 'metalness'
  | 'occlusion'
  | 'emissive'
  | 'alpha'
  | 'bump'
  | 'clearcoat'
  | 'clearcoatRoughness'
  | 'clearcoatNormal'
  | 'sheenColor'
  | 'sheenRoughness'
  | 'specular'
  | 'specularColor'
  | 'transmission'
  | 'thickness'
  | 'iridescence'
  | 'iridescenceThickness'
  | 'anisotropy'
  | 'other'

/** 贴图语义通道展示元信息（中文标签、强调色、默认色彩空间与推荐自定义输入标识符）。 */
export interface ModelTextureRoleMeta {
  readonly label: string
  readonly color: string
  readonly colorSpace: TextureColorSpace
  readonly uniformName: string
}

/** 全部模型贴图语义通道元信息映射表。 */
export const MODEL_TEXTURE_ROLE_META: Readonly<Record<ModelTextureRole, ModelTextureRoleMeta>> = {
  baseColor: { label: '基础色', color: '#38e8ff', colorSpace: 'srgb', uniformName: 'uBaseColorMap' },
  normal: { label: '法线', color: '#a78bfa', colorSpace: 'linear', uniformName: 'uNormalMap' },
  metallicRoughness: { label: '金属粗糙', color: '#f59e0b', colorSpace: 'linear', uniformName: 'uMetallicRoughnessMap' },
  roughness: { label: '粗糙度', color: '#f59e0b', colorSpace: 'linear', uniformName: 'uRoughnessMap' },
  metalness: { label: '金属度', color: '#fbbf24', colorSpace: 'linear', uniformName: 'uMetallicMap' },
  occlusion: { label: '环境遮蔽', color: '#34d399', colorSpace: 'linear', uniformName: 'uAoMap' },
  emissive: { label: '自发光', color: '#fb7185', colorSpace: 'srgb', uniformName: 'uEmissiveMap' },
  alpha: { label: '透明通道', color: '#94a3b8', colorSpace: 'linear', uniformName: 'uAlphaMap' },
  bump: { label: '凹凸', color: '#c084fc', colorSpace: 'linear', uniformName: 'uBumpMap' },
  clearcoat: { label: '清漆', color: '#60a5fa', colorSpace: 'linear', uniformName: 'uClearcoatMap' },
  clearcoatRoughness: { label: '清漆粗糙', color: '#60a5fa', colorSpace: 'linear', uniformName: 'uClearcoatRoughnessMap' },
  clearcoatNormal: { label: '清漆法线', color: '#a78bfa', colorSpace: 'linear', uniformName: 'uClearcoatNormalMap' },
  sheenColor: { label: '光泽色', color: '#f472b6', colorSpace: 'srgb', uniformName: 'uSheenColorMap' },
  sheenRoughness: { label: '光泽粗糙', color: '#f472b6', colorSpace: 'linear', uniformName: 'uSheenRoughnessMap' },
  specular: { label: '高光强度', color: '#fde047', colorSpace: 'linear', uniformName: 'uSpecularMap' },
  specularColor: { label: '高光色', color: '#fde047', colorSpace: 'srgb', uniformName: 'uSpecularColorMap' },
  transmission: { label: '透射', color: '#2dd4bf', colorSpace: 'linear', uniformName: 'uTransmissionMap' },
  thickness: { label: '厚度', color: '#2dd4bf', colorSpace: 'linear', uniformName: 'uThicknessMap' },
  iridescence: { label: '虹彩', color: '#e879f9', colorSpace: 'linear', uniformName: 'uIridescenceMap' },
  iridescenceThickness: { label: '虹彩厚度', color: '#e879f9', colorSpace: 'linear', uniformName: 'uIridescenceThicknessMap' },
  anisotropy: { label: '各向异性', color: '#38bdf8', colorSpace: 'linear', uniformName: 'uAnisotropyMap' },
  other: { label: '模型贴图', color: '#94a3b8', colorSpace: 'srgb', uniformName: 'uModelTex' },
}

const MODEL_TEXTURE_ROLE_SET = new Set<string>(Object.keys(MODEL_TEXTURE_ROLE_META))

/** 校验给定值是否为受支持的模型贴图语义角色。 */
export function isModelTextureRole(value: unknown): value is ModelTextureRole {
  return typeof value === 'string' && MODEL_TEXTURE_ROLE_SET.has(value)
}

/** 返回模型贴图语义角色的中文展示名称。 */
export function modelTextureRoleLabel(role: ModelTextureRole): string {
  return MODEL_TEXTURE_ROLE_META[role]?.label ?? '模型贴图'
}

/** 返回模型贴图语义角色的视觉点缀色。 */
export function modelTextureRoleColor(role: ModelTextureRole): string {
  return MODEL_TEXTURE_ROLE_META[role]?.color ?? '#94a3b8'
}

/** 返回模型贴图语义角色对应的推荐着色器 Uniform 标识符名称。 */
export function suggestedUniformNameForRole(role: ModelTextureRole): string {
  return MODEL_TEXTURE_ROLE_META[role]?.uniformName ?? 'uModelTex'
}

/** 构造模型提取贴图在 `AssetBlobStore` 与 `SceneDocument.assets` 中的确定性资产 ID（同模型文件自动去重）。 */
export function makeModelTextureAssetId(modelBlobId: string, sourceKey: string): string {
  const safeBlob = modelBlobId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'mdl'
  const safeSrc = sourceKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || '0'
  return `asset:${safeBlob}_${safeSrc}`
}

/** 某张模型内置贴图在指定材质槽中的通道绑定记录（如同一张 ORM 贴图同时绑定 `metallicRoughness` 与 `occlusion`）。 */
export interface SceneModelTextureUsage {
  readonly slotKey: string
  readonly role: ModelTextureRole
  readonly colorSpace: TextureColorSpace
  readonly wrap: TextureWrapMode
  readonly filter: TextureFilterMode
  /** 使用的 UV 通道索引（`0` 为 `uv`，`1` 为 `uv1` 等；省略时为 `0`）。 */
  readonly uvChannel?: number | undefined
}

/** 缓存于场景模型条目中的内置贴图资产描述（二进制内容托管于 `AssetBlobStore` 并在 `SceneDocument.assets` 登记元数据）。 */
export interface SceneModelTextureEntry {
  /** 指向 `SceneDocument.assets` 与 `AssetBlobStore` 的 `asset:*` 标识。 */
  readonly assetId: string
  /** 模型内部稳定来源键（如 `i0` / `t2`），供跨设备导入归档或缓存缺失时从 `.glb` 无损重建同一资产。 */
  readonly sourceKey: string
  readonly name: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  /** 推荐默认采样器配置（从 glTF 材质语义与 sampler 提取）。 */
  readonly colorSpace: TextureColorSpace
  readonly wrap: TextureWrapMode
  readonly filter: TextureFilterMode
  /** 该贴图在模型各材质槽中承担的语义角色清单（空数组表示模型内嵌但未挂在标准槽上的贴图）。 */
  readonly usages: SceneModelTextureUsage[]
}

/** 模型内置动画片段元信息（由解析后的 glTF 动画提取，供 UI 展示与切换）。 */
export interface SceneModelAnimationClipInfo {
  readonly index: number
  readonly name: string
  readonly duration: number
}

/** 模型动画播放配置（持久化于场景文档中，旧场景缺失该字段时自动回退默认值）。 */
export interface SceneModelAnimationState {
  /** 当前选中的动画片段索引（`0..N-1`），`-1` 表示停留在绑定姿势（静止）。 */
  clipIndex: number
  /** 是否播放该模型自带的动画。 */
  playing: boolean
  /** 是否循环播放（`true` 循环，`false` 单次播完停留在末帧）。 */
  loop: boolean
  /** 播放倍速（默认 `1`，运行时约束在 `0.1` ~ `4`）。 */
  speed: number
}

/** 模型动画默认播放状态。 */
export const DEFAULT_MODEL_ANIMATION_STATE: Readonly<SceneModelAnimationState> = {
  clipIndex: 0,
  playing: true,
  loop: true,
  speed: 1,
}

/** 解析并规范化模型动画配置（缺省或异常字段自动回退默认值）。 */
export function resolveModelAnimationState(
  animation: SceneModelAnimationState | undefined,
): SceneModelAnimationState {
  if (!animation) return { ...DEFAULT_MODEL_ANIMATION_STATE }
  return {
    clipIndex: Number.isInteger(animation.clipIndex) && animation.clipIndex >= -1 ? animation.clipIndex : 0,
    playing: typeof animation.playing === 'boolean' ? animation.playing : true,
    loop: typeof animation.loop === 'boolean' ? animation.loop : true,
    speed:
      typeof animation.speed === 'number' && Number.isFinite(animation.speed)
        ? Math.max(0.1, Math.min(4, animation.speed))
        : 1,
  }
}

/** 场景文档中的单个模型实例条目。 */
export interface SceneModelEntry {
  id: string
  modelBlobId: string
  name: string
  transform: SceneTransform
  /** 是否归一化模型尺寸（居中并将包围球半径缩放到 1，默认开启）。 */
  normalize: boolean
  slots: SceneMaterialSlot[]
  meshes: SceneMeshEntry[]
  /** 可选：导入模型时从 glTF/GLB 提取并保留的内置贴图资源清单（供着色器引用与槽位快速匹配）。 */
  textures?: SceneModelTextureEntry[] | undefined
  visible: boolean
  /** 可选：模型自带动画播放配置（仅含内置动画的模型需要持久化）。 */
  animation?: SceneModelAnimationState | undefined
}

/** 场景着色器引用使用的输出目标选择策略。 */
export type SceneShaderOutputTarget = 'auto' | 'materialOutput' | 'mrtOutput'

/** 场景对独立着色器项目的引用条目。 */
export interface SceneShaderRef {
  /** 场景内的局部稳定引用 ID。 */
  refId: string
  /** 指向 `ProjectStore` 中着色器项目的全局 ID。 */
  projectId: string
  /** 输出节点选择策略（`auto` 时优先 `materialOutput`，其次 `mrtOutput` target0）。 */
  output: SceneShaderOutputTarget
  /** 大纲与分配标记色（十六进制）。 */
  labelColor: string
  /** 可选：该着色器引用在当前场景下的 Uniform 覆盖表（键为 `MaterialUniformDef.id`）。 */
  uniformOverrides?: Record<string, SceneUniformOverride> | undefined
}

/** 场景轨道相机状态。 */
export interface SceneCameraState {
  target: [number, number, number]
  yaw: number
  pitch: number
  distance: number
}

/** 完整场景文档结构（`kind = 'scene'`，与图文档共用 schema `0.2.0`）。 */
export interface SceneDocument {
  kind: 'scene'
  name: string
  models: SceneModelEntry[]
  shaderRefs: SceneShaderRef[]
  /** 键为 `slotAssignmentKey(modelId, slotKey)`，值为 `refId`。 */
  slotAssignments: Record<string, string>
  /** 键为 `meshOverrideKey(modelId, meshPath)`，值为 `refId` 或 `'clay'`（强制灰模）。 */
  meshOverrides: Record<string, string>
  /** 可选：按材质槽（`slotAssignmentKey(modelId, slotKey)`）覆盖已分配着色器的 Uniform 值。 */
  slotUniformOverrides?: Record<string, Record<string, SceneUniformOverride>> | undefined
  /** 可选：在场景内直接上传的贴图覆盖资产元数据（二进制内容托管于 IndexedDB `AssetBlobStore`）。 */
  assets?: Record<string, TextureAssetRecord> | undefined
  camera: SceneCameraState
}

/** 模型几何与着色器绑定诊断信息。 */
export interface SceneDiagnostic {
  readonly code: 'missing-uv' | 'missing-attribute' | 'blob-missing' | 'size-warning'
  readonly modelId: string
  readonly meshPath?: string | undefined
  readonly message: string
}

/** 单个着色器引用运行时的编译与就绪状态。 */
export type ShaderRuntimeStatus = 'idle' | 'compiling' | 'ready' | 'missing' | 'error'

/** 场景大纲/视窗的当前选中目标。 */
export type SceneSelection =
  | { readonly kind: 'model'; readonly modelId: string }
  | { readonly kind: 'slot'; readonly modelId: string; readonly slotKey: string }
  | { readonly kind: 'mesh'; readonly modelId: string; readonly meshPath: string; readonly slotKey: string }
  | null

/** 拖放着色器时的实时预览目标（用于在 3D 视窗中高亮将要生效的网格线框）。 */
export type SceneShaderDragTarget =
  | {
      readonly kind: 'slot'
      readonly modelId: string
      readonly slotKey: string
      readonly hoveredMeshPath?: string | undefined
      readonly color?: string | undefined
    }
  | {
      readonly kind: 'mesh'
      readonly modelId: string
      readonly meshPath: string
      readonly slotKey: string
      readonly color?: string | undefined
    }

/** 场景着色器引用标记色预设色板。 */
export const SCENE_REF_COLOR_PRESETS: readonly string[] = [
  '#38e8ff',
  '#34d399',
  '#f59e0b',
  '#a78bfa',
  '#f472b6',
  '#60a5fa',
  '#fb7185',
  '#2dd4bf',
] as const

/** 默认场景轨道相机参数。 */
export function createDefaultSceneCamera(): SceneCameraState {
  return {
    target: [0, 0, 0],
    yaw: 0.45,
    pitch: 0.28,
    distance: 3.4,
  }
}

/** 构造一份空白场景文档。 */
export function createEmptySceneDocument(name = '新建预览场景'): SceneDocument {
  return {
    kind: 'scene',
    name,
    models: [],
    shaderRefs: [],
    slotAssignments: {},
    meshOverrides: {},
    camera: createDefaultSceneCamera(),
  }
}

/** 构造材质槽分配字典键。 */
export function slotAssignmentKey(modelId: string, slotKey: string): string {
  return `${modelId}::${slotKey}`
}

/** 构造单网格覆盖字典键。 */
export function meshOverrideKey(modelId: string, meshPath: string): string {
  return `${modelId}::${meshPath}`
}

/** 按优先级叠加多层场景 Uniform 覆盖（着色器默认 → 着色器引用覆盖 → 材质槽覆盖），自动做类型兼容规整。 */
export function applySceneUniformOverrides(
  baseUniforms: readonly MaterialUniformDef[] | undefined,
  ...layers: readonly (Readonly<Record<string, SceneUniformOverride>> | undefined)[]
): MaterialUniformDef[] {
  if (!baseUniforms || baseUniforms.length === 0) return []
  return baseUniforms.map(base => {
    const out = cloneMaterialUniformDef(base)
    for (const layer of layers) {
      if (!layer) continue
      const ov = layer[out.id]
      if (!ov) continue
      out.value = adaptUniformValueForType(ov.value, out.type, out.type)
      if (isTextureUniformType(out.type)) {
        if (isTextureColorSpace(ov.colorSpace)) out.colorSpace = ov.colorSpace
        else if (!out.colorSpace) out.colorSpace = defaultTextureColorSpaceFor(out.type)
        if (isTextureWrapMode(ov.wrap)) out.wrap = ov.wrap
        else if (!out.wrap) out.wrap = DEFAULT_TEXTURE_WRAP
        if (isTextureFilterMode(ov.filter)) out.filter = ov.filter
        else if (!out.filter) out.filter = DEFAULT_TEXTURE_FILTER
      }
    }
    return out
  })
}

/** 按优先级（网格覆盖 > 材质槽分配 > 灰模兜底）解析指定网格最终应使用的着色器引用 ID 或 `'clay'`。 */
export function resolveMeshAssignment(
  scene: SceneDocument,
  modelId: string,
  meshPath: string,
  slotKey: string,
): string | 'clay' {
  const override = scene.meshOverrides[meshOverrideKey(modelId, meshPath)]
  if (override === 'clay') return 'clay'
  if (override) return override
  const slotRef = scene.slotAssignments[slotAssignmentKey(modelId, slotKey)]
  return slotRef || 'clay'
}

/**
 * 解析在场景中拖放着色器到指定目标时，实际会生效（受此次分配影响）的网格路径列表。
 * - `mesh` 模式（按住 Alt 拖到视窗或拖到大纲网格行）：仅作用于目标单个网格；
 * - `slot` 模式（直接拖到视窗或拖到大纲材质槽行）：作用于该材质槽下所有未设置独立网格覆盖的网格。
 */
export function resolveDragAffectedMeshes(
  scene: SceneDocument,
  target: SceneShaderDragTarget,
): {
  readonly affectedPaths: string[]
  readonly skippedOverriddenCount: number
} {
  const model = scene.models.find(m => m.id === target.modelId)
  if (!model || !model.visible) {
    return { affectedPaths: [], skippedOverriddenCount: 0 }
  }
  if (target.kind === 'mesh') {
    const exists = model.meshes.some(m => m.path === target.meshPath)
    return { affectedPaths: exists ? [target.meshPath] : [], skippedOverriddenCount: 0 }
  }
  const affectedPaths: string[] = []
  let skippedOverriddenCount = 0
  for (const m of model.meshes) {
    if (m.slotKey !== target.slotKey) continue
    if (scene.meshOverrides[meshOverrideKey(model.id, m.path)]) {
      skippedOverriddenCount++
    } else {
      affectedPaths.push(m.path)
    }
  }
  return { affectedPaths, skippedOverriddenCount }
}

/** 单条材质槽贴图到目标着色器二维纹理 Uniform 的自动匹配结果。 */
export interface MatchedSlotTextureBinding {
  readonly uniformId: string
  readonly uniformName: string
  readonly assetId: string
  readonly textureName: string
  readonly role: ModelTextureRole
  readonly colorSpace: TextureColorSpace
  readonly wrap: TextureWrapMode
  readonly filter: TextureFilterMode
}

function tokenizeUniformName(name: string): { lower: string; tokens: Set<string> } {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
  const parts = spaced.split(/\s+/).filter(Boolean)
  // 去掉常见单字母前缀 u（如 uBaseColor -> base color）
  if (parts.length > 1 && parts[0] === 'u') parts.shift()
  return { lower: parts.join(''), tokens: new Set(parts) }
}

function inferRoleCandidatesForUniformName(name: string): {
  readonly roles: readonly ModelTextureRole[]
  readonly generic: boolean
} {
  const { lower, tokens } = tokenizeUniformName(name)
  const has = (...words: string[]) => words.some(w => tokens.has(w) || lower.includes(w))
  const hasExact = (...words: string[]) => words.some(w => tokens.has(w))

  if (has('clearcoat', 'coat')) {
    if (has('normal', 'nrm')) return { roles: ['clearcoatNormal'], generic: false }
    if (has('rough')) return { roles: ['clearcoatRoughness'], generic: false }
    return { roles: ['clearcoat'], generic: false }
  }
  if (has('sheen')) {
    if (has('rough')) return { roles: ['sheenRoughness'], generic: false }
    return { roles: ['sheenColor'], generic: false }
  }
  if (has('specular', 'spec')) {
    if (has('color', 'col', 'tint')) return { roles: ['specularColor', 'specular'], generic: false }
    return { roles: ['specular', 'specularColor'], generic: false }
  }
  if (has('iridesc')) {
    if (has('thick')) return { roles: ['iridescenceThickness'], generic: false }
    return { roles: ['iridescence'], generic: false }
  }
  if (has('aniso')) return { roles: ['anisotropy'], generic: false }
  if (has('transmis')) return { roles: ['transmission'], generic: false }
  if (has('thick')) return { roles: ['thickness'], generic: false }
  if (has('emiss', 'glow')) return { roles: ['emissive'], generic: false }
  if (has('normal') || hasExact('nrm', 'nor', 'norm')) return { roles: ['normal', 'bump'], generic: false }
  if (has('bump', 'height', 'disp')) return { roles: ['bump', 'normal'], generic: false }
  if (has('occlu', 'ambient') || hasExact('ao')) return { roles: ['occlusion'], generic: false }

  const mentionsMetal = has('metal')
  const mentionsRough = has('rough')
  if ((mentionsMetal && mentionsRough) || hasExact('orm', 'arm', 'mr', 'mra', 'rma')) {
    return { roles: ['metallicRoughness', 'roughness', 'metalness'], generic: false }
  }
  if (mentionsRough) return { roles: ['roughness', 'metallicRoughness'], generic: false }
  if (mentionsMetal) return { roles: ['metalness', 'metallicRoughness'], generic: false }
  if (has('alpha', 'opac', 'mask')) return { roles: ['alpha'], generic: false }
  if (has('base', 'albedo', 'diffuse', 'color') || hasExact('col', 'bc', 'diff', 'alb')) {
    return { roles: ['baseColor'], generic: false }
  }
  if (
    hasExact('tex', 'texture', 'map', 'img', 'image', 'main', 'surface') ||
    /^(tex|texture|map|img)\d*$/.test(lower)
  ) {
    return { roles: ['baseColor'], generic: true }
  }
  return { roles: [], generic: false }
}

/**
 * 按命名语义将指定材质槽的 glTF 内置贴图自动匹配到目标着色器的 `texture2d` 自定义输入上。
 * - 优先精确匹配各 PBR 通道（基础色、法线、金属粗糙/ORM、环境遮蔽、自发光及扩展通道）；
 * - 若着色器仅含通用名（如 `uTex`）且尚无其他输入匹配基础色，则回退匹配该槽位的基础色贴图（或首张槽位贴图）。
 */
export function matchSlotTexturesToUniforms(
  model: SceneModelEntry,
  slotKey: string,
  uniforms: readonly MaterialUniformDef[],
): MatchedSlotTextureBinding[] {
  const textures = model.textures ?? []
  if (textures.length === 0) return []

  const slotBindingsByRole = new Map<
    ModelTextureRole,
    { tex: SceneModelTextureEntry; usage: SceneModelTextureUsage }
  >()
  let firstSlotEntry: { tex: SceneModelTextureEntry; usage: SceneModelTextureUsage } | null = null

  for (const tex of textures) {
    for (const usage of tex.usages) {
      if (usage.slotKey !== slotKey) continue
      if (!firstSlotEntry) firstSlotEntry = { tex, usage }
      if (!slotBindingsByRole.has(usage.role)) {
        slotBindingsByRole.set(usage.role, { tex, usage })
      }
    }
  }
  if (slotBindingsByRole.size === 0) return []

  const tex2dUniforms = uniforms.filter(u => u.type === 'texture2d')
  if (tex2dUniforms.length === 0) return []

  const matched: MatchedSlotTextureBinding[] = []
  const genericUniforms: MaterialUniformDef[] = []
  let baseColorMatched = false

  for (const u of tex2dUniforms) {
    const { roles, generic } = inferRoleCandidatesForUniformName(u.name)
    if (generic) {
      genericUniforms.push(u)
      continue
    }
    for (const role of roles) {
      const hit = slotBindingsByRole.get(role)
      if (!hit) continue
      if (role === 'baseColor') baseColorMatched = true
      matched.push({
        uniformId: u.id,
        uniformName: u.name,
        assetId: hit.tex.assetId,
        textureName: hit.tex.name,
        role: hit.usage.role,
        colorSpace: hit.usage.colorSpace,
        wrap: hit.usage.wrap,
        filter: hit.usage.filter,
      })
      break
    }
  }

  if (!baseColorMatched && genericUniforms.length > 0) {
    const fallback = slotBindingsByRole.get('baseColor') ?? firstSlotEntry
    const targetUniform = genericUniforms[0]
    if (fallback && targetUniform) {
      matched.push({
        uniformId: targetUniform.id,
        uniformName: targetUniform.name,
        assetId: fallback.tex.assetId,
        textureName: fallback.tex.name,
        role: fallback.usage.role,
        colorSpace: fallback.usage.colorSpace,
        wrap: fallback.usage.wrap,
        filter: fallback.usage.filter,
      })
    }
  }

  return matched
}
