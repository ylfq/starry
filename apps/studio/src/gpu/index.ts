/**
 * WebGPU 渲染与计算子系统精简外部出口。
 * 纯类型/常量请优先从 `./types` 导入，IndexedDB 贴图仓库可从 `./assets/AssetBlobStore` 导入，
 * 读数格式化可从 `./readout/ReadoutPlanner` 导入，避免非 WebGPU 模块拉入运行时依赖。
 */

export {
  BUILTIN_TEXTURE_ASSETS,
  is3DPreviewMode,
  isRotatablePreviewMode,
  MAX_THUMBNAIL_PIXEL_SIZE,
  PREVIEW_CHANNELS,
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
