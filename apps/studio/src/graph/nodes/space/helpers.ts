/**
 * 「坐标变换」分组共享数学辅助函数。
 * 所有模型与相机变换矩阵均 100% 通过 `ops.uniform('builtin:uni:*', ...)` 读取单一底层数据源。
 */

import type { ShaderOps } from '../../compile/ShaderOperations'
import type { EnumOption } from '../../GraphTypes'

type SpaceVectorSemantic = 'point' | 'normal' | 'direction'

/** 坐标变换节点的向量语义枚举选项（坐标点 / 法线 / 方向）。 */
export const SPACE_MODE_OPTIONS: readonly EnumOption[] = [
  { value: 'point', label: '坐标点' },
  { value: 'normal', label: '法线' },
  { value: 'direction', label: '方向' },
]

/** 安全读取空间变换节点的向量语义参数，未知值回退为 `'point'`。 */
export function readSpaceMode(raw: unknown): SpaceVectorSemantic {
  return raw === 'normal' || raw === 'direction' ? raw : 'point'
}

/** 用 4×4 齐次变换矩阵变换三维空间点 `(x, y, z, 1.0)` 并返回 `.xyz`。 */
export function transformPoint4<T>(ops: ShaderOps<T>, mat4Expr: T, point: T): T {
  const p = ops.let(point)
  const h = ops.vec('vec4', ops.comp(p, 'x'), ops.comp(p, 'y'), ops.comp(p, 'z'), ops.n(1))
  const r = ops.let(ops.mul(mat4Expr, h))
  return ops.vec('color', ops.comp(r, 'x'), ops.comp(r, 'y'), ops.comp(r, 'z'))
}

/** 用 4×4 齐次变换矩阵左上 3×3 子块变换三维方向向量 `(x, y, z, 0.0)` 并返回 `.xyz`（不受平移影响）。 */
export function transformDirection4<T>(ops: ShaderOps<T>, mat4Expr: T, dir: T): T {
  const d = ops.let(dir)
  const h = ops.vec('vec4', ops.comp(d, 'x'), ops.comp(d, 'y'), ops.comp(d, 'z'), ops.n(0))
  const r = ops.let(ops.mul(mat4Expr, h))
  return ops.vec('color', ops.comp(r, 'x'), ops.comp(r, 'y'), ops.comp(r, 'z'))
}

/**
 * 计算 `transpose(upper3x3(mat4Expr)) * vec`：
 * 对于世界变换矩阵 `M = modelWorldMatrix`，`(M_{3x3})^T` 正好是世界法线转回本地法线的逆转置矩阵 `(M^{-1})^{-T}`，
 * 仅需三次点积、无需在着色器中求矩阵逆，且在非均匀缩放下严格保持法线垂直性。
 */
export function transformUpper3Transpose<T>(ops: ShaderOps<T>, mat4Expr: T, vec: T): T {
  const m = ops.let(mat4Expr)
  const v = ops.let(vec)
  const colXyz = (idx: number) => {
    const c = ops.let(ops.col(m, idx))
    return ops.vec('color', ops.comp(c, 'x'), ops.comp(c, 'y'), ops.comp(c, 'z'))
  }
  return ops.vec(
    'color',
    ops.dot(colXyz(0), v),
    ops.dot(colXyz(1), v),
    ops.dot(colXyz(2), v),
  )
}

/** 计算两个三维向量的叉积 `a × b`。 */
export function cross3<T>(ops: ShaderOps<T>, a: T, b: T): T {
  const va = ops.let(a)
  const vb = ops.let(b)
  const ax = ops.comp(va, 'x')
  const ay = ops.comp(va, 'y')
  const az = ops.comp(va, 'z')
  const bx = ops.comp(vb, 'x')
  const by = ops.comp(vb, 'y')
  const bz = ops.comp(vb, 'z')
  return ops.vec(
    'color',
    ops.sub(ops.mul(ay, bz), ops.mul(az, by)),
    ops.sub(ops.mul(az, bx), ops.mul(ax, bz)),
    ops.sub(ops.mul(ax, by), ops.mul(ay, bx)),
  )
}
