/**
 * WGSL 跨阶段 Varying 插值与采样修饰符规整工具。
 * 运行时 `ExpressionBuilder` 与代码导出器 `TslCodeExporter` 共享此唯一规则，防止整数属性插值漂移。
 */

import { laneType, type MathType } from '../../math'
import type { VaryingInterpolation, VaryingSampling } from './ShaderOperations'

/** 经 WGSL 跨阶段规则规整后的 Varying 插值与采样配置结果。 */
export interface NormalizedVaryingOptions {
  readonly type: VaryingInterpolation
  readonly sampling: Exclude<VaryingSampling, 'auto'> | null
  readonly isDefault: boolean
}

/** 按 WGSL 跨阶段 IO 规则规整 Varying 插值与采样参数（整数强制 `flat`，消除非法修饰组合）。 */
export function normalizeVaryingOptions(
  type: MathType,
  interpolation: VaryingInterpolation,
  sampling: VaryingSampling,
): NormalizedVaryingOptions {
  const family = laneType(type)
  if (family === 'int' || family === 'uint') {
    const effSampling = sampling === 'first' ? 'first' : 'either'
    return {
      type: 'flat',
      sampling: effSampling,
      isDefault: sampling !== 'first',
    }
  }
  if (interpolation === 'flat') {
    const effSampling = sampling === 'first' || sampling === 'either' ? sampling : null
    return { type: 'flat', sampling: effSampling, isDefault: false }
  }
  const effSampling =
    sampling === 'center' || sampling === 'centroid' || sampling === 'sample' ? sampling : null
  return {
    type: interpolation,
    sampling: effSampling,
    isDefault: interpolation === 'perspective' && effSampling === null,
  }
}
