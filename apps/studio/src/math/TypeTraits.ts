/**
 * 具体数学类型的结构特征提取与偏好距离计算。
 * 供类型求解器候选排序与属性面板 `N × T` 向量控件拆分使用。
 */

import { laneCount, laneType, matrixSize, scalarWgsl, type MathType, type ScalarType, type Width } from './MathTypes'

/** 单个具体数学类型在形状、维度 N 与元素标量 T 三个正交轴上的结构特征。 */
export interface TypeTraits {
  readonly shape: 'scalar' | 'vec' | 'mat'
  readonly width: 1 | Width
  readonly scalar: ScalarType
}

/** 提取任意具体 `MathType` 的形状、维度 N 与底层标量类型 T。 */
export function typeTraits(type: MathType): TypeTraits {
  const m = matrixSize(type)
  if (m) return { shape: 'mat', width: m, scalar: 'scalar' }
  const count = laneCount(type)
  if (count === 1) return { shape: 'scalar', width: 1, scalar: laneType(type) }
  return { shape: 'vec', width: count as Width, scalar: laneType(type) }
}

/** 返回标量元素类型对应的 WGSL 短标签（如 `f32`、`i32`、`u32`、`bool`）。 */
export function scalarLabel(scalar: ScalarType): string {
  return scalarWgsl[scalar]
}

/**
 * 计算候选类型 `candidate` 相对目标偏好类型 `preferred` 在 `(shape, N, T)` 维度上的结构距离。
 * 距离越小表示越能维持用户既有的维度 N 或元素类型 T：
 * - 0：完全一致
 * - 1：形状相同且维度 N 相同（例如 `vec3<f32>` → `vec3<i32>`，保留 Z 端口）
 * - 2：形状相同且标量类型 T 相同（例如 `vec2<i32>` → `vec3<i32>`，不意外切回 f32）
 * - 3：仅形状相同（例如 `vec2<f32>` → `vec3<i32>`）
 * - 4：标量与向量跨维但同元素类型 T（例如 `f32` → `vec2<f32>`）
 * - 5：其他跨形状转换
 */
export function aggregateDistance(candidate: MathType, preferred: MathType): number {
  if (candidate === preferred) return 0
  const a = typeTraits(candidate)
  const b = typeTraits(preferred)
  if (a.shape === b.shape) {
    if (a.width === b.width) return 1
    if (a.scalar === b.scalar) return 2
    return 3
  }
  if (a.scalar === b.scalar && a.shape !== 'mat' && b.shape !== 'mat') return 4
  return 5
}
