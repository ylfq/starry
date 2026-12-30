/**
 * WebGPU 渲染与计算子系统精简外部出口。
 * 纯类型/常量请优先从 `./types` 导入，IndexedDB 贴图仓库可从 `./assets/AssetBlobStore` 导入，
 * 读数格式化可从 `./readout/ReadoutPlanner` 导入，避免非 WebGPU 模块拉入运行时依赖。
 */

export {
  ALL_BUILTIN_TEXTURE_ASSETS,
  BUILTIN_3D_TEXTURE_ASSETS,
  BUILTIN_ARRAY_TEXTURE_ASSETS,
  BUILTIN_CUBE_TEXTURE_ASSETS,
  BUILTIN_TEXTURE_ASSETS,
  builtinTextureAssetsFor,
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  EXPOSURE_MAX,
  EXPOSURE_MIN,
  is3DPreviewMode,
  isRotatablePreviewMode,
  isToneMappingMode,
  MAX_THUMBNAIL_PIXEL_SIZE,
  PREVIEW_CHANNELS,
  TONE_MAPPING_MODES,
  toneMappingLabel,
  type BakeChannel,
  type BuiltinTextureAssetOption,
  type EvalStage,
  type GPUStatus,
  type MainDrawReason,
  type MainFrameMetrics,
  type MainViewConfig,
  type PreviewChannel,
  type PreviewMode,
  type SurfaceDrawOptions,
  type TextureAssetRecord,
  type ToneMappingMode,
} from './types'
export { GPUContext } from './core/GPUContext'
export { GPUService, gpuServiceKey } from './runtime/GPUService'
export { ShowcaseRenderer, type ShowcaseSurfaceOptions } from './showcase/ShowcaseRenderer'
export { downloadTslModuleFile, generateTslModuleCode } from './export/tsl'
export {
  getAssetBlob,
  getAssetDataUrl,
  pruneAssetBlobsOnStartup,
  putAssetBlob,
  putAssetDataUrl,
} from './assets/AssetBlobStore'
export { GalaxyGpuRenderer, type GalaxyDrawParams } from './galaxy/GalaxyGpuRenderer'
export {
  buildGalaxyField,
  computeStarZoomScale,
  GALAXY_EXIT_ZOOM,
  GALAXY_MIN_ZOOM,
  GALAXY_SWITCH_ZOOM,
  type ConstellationLine,
  type GalaxyField,
  type GalaxyStar,
} from './galaxy/galaxyField'
export {
  applySceneUniformOverrides,
  createDefaultSceneCamera,
  createEmptySceneDocument,
  DEFAULT_MODEL_ANIMATION_STATE,
  isModelTextureRole,
  makeModelTextureAssetId,
  matchSlotTexturesToUniforms,
  meshOverrideKey,
  MODEL_TEXTURE_ROLE_META,
  modelTextureRoleColor,
  modelTextureRoleLabel,
  resolveDragAffectedMeshes,
  resolveMeshAssignment,
  resolveModelAnimationState,
  SCENE_REF_COLOR_PRESETS,
  slotAssignmentKey,
  suggestedUniformNameForRole,
  type MatchedSlotTextureBinding,
  type ModelTextureRole,
  type ModelTextureRoleMeta,
  type SceneCameraState,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneMaterialSlot,
  type SceneMeshEntry,
  type SceneModelAnimationClipInfo,
  type SceneModelAnimationState,
  type SceneModelEntry,
  type SceneModelTextureEntry,
  type SceneModelTextureUsage,
  type SceneSelection,
  type SceneShaderDragTarget,
  type SceneShaderOutputTarget,
  type SceneShaderRef,
  type SceneTransform,
  type SceneUniformOverride,
  type ShaderRuntimeStatus,
} from './scene/SceneTypes'
export {
  disposeParsedModelAsset,
  MODEL_WARN_BYTES,
  parseModelBlob,
  restoreModelRestPose,
  type ExtractedModelTexture,
  type ParsedModelAsset,
  type ParsedModelMesh,
  type RestPoseNodeSnapshot,
} from './scene/ModelImporter'
export {
  SceneRenderer,
  type SceneModelPlaybackSnapshot,
  type ScenePickResult,
  type SceneShaderLoader,
} from './scene/SceneRenderer'
export type { ShaderProjectPayload } from './scene/ShaderRuntime'
