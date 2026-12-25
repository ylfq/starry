/**
 * WebGPU 渲染与计算子系统精简外部出口。
 * 纯类型/常量请优先从 `./types` 导入，IndexedDB 贴图仓库可从 `./assets/AssetBlobStore` 导入，
 * 读数格式化可从 `./readout/ReadoutPlanner` 导入，避免非 WebGPU 模块拉入运行时依赖。
 */

export {
  BUILTIN_TEXTURE_ASSETS,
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
  createDefaultSceneCamera,
  createEmptySceneDocument,
  meshOverrideKey,
  resolveMeshAssignment,
  SCENE_REF_COLOR_PRESETS,
  slotAssignmentKey,
  type SceneCameraState,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneMaterialSlot,
  type SceneMeshEntry,
  type SceneModelEntry,
  type SceneSelection,
  type SceneShaderOutputTarget,
  type SceneShaderRef,
  type SceneTransform,
  type ShaderRuntimeStatus,
} from './scene/SceneTypes'
export {
  MODEL_WARN_BYTES,
  parseModelBlob,
  type ParsedModelAsset,
  type ParsedModelMesh,
} from './scene/ModelImporter'
export { SceneRenderer, type ScenePickResult, type SceneShaderLoader } from './scene/SceneRenderer'
export type { ShaderProjectPayload } from './scene/ShaderRuntime'
