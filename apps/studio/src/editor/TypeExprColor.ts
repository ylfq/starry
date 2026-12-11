/**
 * 泛型类型表达式（`TypeExpr`）的 WGSL 视觉配色与约束说明辅助函数。
 * 供 WGSL 运算库详情面板展示泛型输入/输出端口的指示圆点颜色及悬停提示文本。
 */

import type { GenericClause, TypeExpr } from '@starry/type-solver'
import {
  WGSL_AXIS_DIM,
  WGSL_AXIS_SCALAR,
  makeMathType,
  wgslSolver,
  type GenWidth,
} from '../adapters/wgslTypeDomain'
import type { ScalarType } from '../math'
import { portTypes } from './PortTypes'

const SCALARS: readonly ScalarType[] = ['scalar', 'int', 'uint', 'bool']

/** 为任意泛型或具体 WGSL `TypeExpr` 推导与全局端口色系一致的代表色。 */
export function typeExprColor(expr: TypeExpr): string {
  switch (expr.kind) {
    case 'product': {
      const dimAxis = expr.axes[WGSL_AXIS_DIM]!
      const scalarAxis = expr.axes[WGSL_AXIS_SCALAR]!
      const constScalar = scalarAxis.kind === 'axisConst' ? SCALARS[scalarAxis.valueIndex] : undefined

      if (expr.ctor === 'mat' || expr.ctor.startsWith('mat')) return '#b68eff'

      if (expr.ctor === 'scalar') {
        return constScalar ? portTypes[constScalar].color : '#82c8e8'
      }

      if (expr.ctor === 'vec' || expr.ctor.startsWith('vec')) {
        if (dimAxis.kind === 'axisConst' && constScalar) {
          return portTypes[makeMathType('vec', (dimAxis.valueIndex + 1) as GenWidth, constScalar)].color
        }
        if (constScalar) {
          return constScalar === 'scalar'
            ? '#56de84'
            : constScalar === 'bool'
              ? '#fa7b82'
              : constScalar === 'uint'
                ? '#d4e054'
                : '#6aaeff'
        }
        return '#82c8e8'
      }

      if (expr.ctor === 'gen') {
        if (constScalar) {
          return constScalar === 'scalar'
            ? '#48d8e8'
            : constScalar === 'bool'
              ? '#fa7b82'
              : constScalar === 'uint'
                ? '#d4e054'
                : '#6aaeff'
        }
        return '#82c8e8'
      }
      return '#82c8e8'
    }
    case 'union': {
      let best: TypeExpr | undefined
      let bestPrio = -1
      for (const b of expr.branches) {
        const prio = b.kind === 'product' ? (wgslSolver.domain.ctorPriority.get(b.ctor) ?? 0) : -1
        if (prio > bestPrio) {
          bestPrio = prio
          best = b
        }
      }
      return best ? typeExprColor(best) : '#a5c4df'
    }
    case 'tuple':
      return typeExprColor(expr.elem)
    default:
      return '#a5c4df'
  }
}

/** 生成泛型端口类型表达式的人类可读约束提示文本（用于悬停 title）。 */
export function portConstraintText(expr: TypeExpr, clause: GenericClause): string | undefined {
  return wgslSolver.describeTypeExpr(expr, clause) ?? undefined
}
