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
