/**
 * WebGPU 渲染与计算子系统统一出口。
 * 聚合设备上下文、共享 Uniform 仓库、TSL 表达式与材质构建、异步程序缓存、
 * 数值读数规划/回读内核、离屏 PNG 导出、编辑器主调度器及案例库渲染器。
 */

export { GPUContext, type GPUStatus, type PreviewMode } from './GPUContext'
export { UniformStore, type ScalarNode } from './UniformStore'
export { buildExpression } from './ExpressionBuilder'
export { valueToRGB, makeExportMaterial, makeSurfaceMaterial, type SurfaceMaterialHandle } from './MaterialFactory'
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
export { exportGraphPNG, renderGraphBlob, renderGraphPixels } from './TextureExporter'
export { GPUService, gpuServiceKey } from './GPUService'
export { ShowcaseProgramPool, type CompiledShowcaseProgram } from './ShowcaseProgramPool'
export { ShowcaseRenderer, type ShowcaseSurfaceOptions } from './ShowcaseRenderer'
