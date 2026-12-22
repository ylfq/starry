/**
 * WebGPU 渲染与计算子系统统一出口。
 * 聚合双场景设备上下文、共享 Uniform 仓库、贴图资产仓库、TSL 表达式与材质构建、异步程序缓存、
 * 数值读数规划/回读内核、离屏 PNG 与 PBR 贴图包导出、编辑器主调度器及案例库渲染器。
 */

export {
  GPUContext,
  is3DPreviewMode,
  PREVIEW_CHANNELS,
  type GPUStatus,
  type PreviewChannel,
  type PreviewMode,
  type SurfaceDrawOptions,
} from './GPUContext'
export { UniformStore, type ScalarNode } from './UniformStore'
export {
  blobToDataUrl,
  dataUrlToBlob,
  getAssetBlob,
  getAssetDataUrl,
  peekAssetBlob,
  pruneAssetBlobsOnStartup,
  putAssetBlob,
  putAssetDataUrl,
} from './AssetBlobStore'
export { BUILTIN_TEXTURE_ASSETS, TextureAssetStore, type TextureAssetRecord } from './TextureAssetStore'
export { buildExpression, createTslOps, createTslSession, type EvalStage } from './ExpressionBuilder'
export {
  makeExportMaterial,
  makeHardwareMrtBakeMaterial,
  makeSurfaceMaterial,
  valueToRGB,
  type BakeChannel,
  type MrtBakeTargetSpec,
  type SurfaceMaterialHandle,
} from './MaterialFactory'
export { ProgramCache, type CompiledProgram } from './ProgramCache'
export {
  emptyReadoutPlan,
  formatScalarReadout,
  formatTypedScalar,
  planGraphReadouts,
  readoutPortKey,
  type GraphReadoutPlan,
  type NodeEvalInfo,
  type PortReadout,
  type ReadoutItem,
} from './ReadoutPlanner'
export { ReadoutKernel } from './ReadoutKernel'
export { exportGraphPNG, exportMrtArchiveZip, renderGraphBlob, renderGraphPixels } from './TextureExporter'
export { downloadTslModuleFile, generateTslModuleCode } from './TslCodeExporter'
export { GPUService, gpuServiceKey, type MainDrawReason, type MainFrameMetrics } from './GPUService'
export type { MainViewConfig } from './SurfaceRegistry'
export { ShowcaseProgramPool, type CompiledShowcaseProgram } from './ShowcaseProgramPool'
export { isRotatablePreviewMode, ShowcaseRenderer, type ShowcaseSurfaceOptions } from './ShowcaseRenderer'
