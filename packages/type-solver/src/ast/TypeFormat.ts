/**
 * 通用泛型类型表达式与签名方案格式化器。
 * 产品类型语法形态委托给领域的 `formatProductExpr`，联合、元组、子句头与约束提示由内核统一拼装。
 */

import {
  maskToIndices,
  singleBitIndex,
  type AxisExpr,
  type GenericClause,
  type TypeExpr,
  type TypeParamDecl,
  type TypeScheme,
  type VarEnv,
} from '../ast/TypeAst'
import type { CompiledAxis, CompiledDomain } from '../domain/CompiledDomain'

/** 使用领域轴配置格式化单个位掩码。 */
export function formatAxisMask(axis: CompiledAxis, mask: number): string {
  if (axis.spec.formatMask) return axis.spec.formatMask(mask)
  return maskToIndices(mask)
    .map(idx => formatAxisValue(axis, idx))
    .join(' | ')
}

/** 使用领域轴配置格式化单个取值下标。 */
export function formatAxisValue(axis: CompiledAxis, valueIndex: number): string {
  if (axis.spec.formatValue) return axis.spec.formatValue(valueIndex)
  return axis.spec.labels?.[valueIndex] ?? axis.spec.values[valueIndex] ?? String(valueIndex)
}

/** 格式化未绑定或绑定环境下的单个轴表达式。 */
export function formatAxisExpr<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  expr: AxisExpr,
  env: VarEnv | null = null,
): string {
  const axis = domain.axes[expr.axis]!
  if (expr.kind === 'axisConst') return formatAxisValue(axis, expr.valueIndex)
  if (expr.kind === 'axisMask') return formatAxisMask(axis, expr.mask)
  if (!env) return expr.name
  const mask = env[expr.slot] ?? 0
  if (mask === 0) return expr.name
  const single = singleBitIndex(mask)
  if (single >= 0) return formatAxisValue(axis, single)
  return mask === axis.defaultMask ? expr.name : formatAxisMask(axis, mask)
}

/** 格式化 `TypeExpr`（`env` 为 `null` 时按泛型签名展示，传入 `VarEnv` 时按收敛后掩码展示）。 */
export function formatTypeExpr<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  expr: TypeExpr,
  env: VarEnv | null = null,
  clause?: GenericClause,
): string {
  switch (expr.kind) {
    case 'void':
      return 'void'
    case 'product':
      return domain.spec.formatProductExpr(
        expr,
        env,
        {
          formatAxis: (axisExpr, axisEnv) => formatAxisExpr(domain, axisExpr, axisEnv),
          formatMask: (axisIndex, mask) => formatAxisMask(domain.axes[axisIndex]!, mask),
        },
        clause,
      )
    case 'union': {
      const parts = expr.branches.map(b => formatTypeExpr(domain, b, env, clause))
      return (env ? [...new Set(parts)] : parts).join(' | ')
    }
    case 'tuple':
      return `Tuple<${formatAxisExpr(domain, expr.dim, env)}, ${formatTypeExpr(domain, expr.elem, env, clause)}>`
  }
}

/** 格式化泛型参数声明（若掩码等于该轴默认掩码则省略 `extends`）。 */
function formatTypeParam<TConcrete extends string>(domain: CompiledDomain<TConcrete>, tp: TypeParamDecl): string {
  const axis = domain.axes[tp.axis]!
  if (tp.mask === axis.defaultMask) return tp.name
  return `${tp.name} extends ${formatAxisMask(axis, tp.mask)}`
}

/** 将单条泛型子句格式化为类 TS 冒号风格签名。 */
export function formatClause<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  includeParamNames = false,
): string {
  const head =
    clause.typeParams.length > 0
      ? `<${clause.typeParams.map(tp => formatTypeParam(domain, tp)).join(', ')}>`
      : ''
  const ins = clause.inputs
    .map(p => {
      const prefix = p.variadic ? '...' : ''
      const name = includeParamNames && p.key ? `${p.key}: ` : ''
      return `${prefix}${name}${formatTypeExpr(domain, p.type, null, clause)}`
    })
    .join(', ')
  const outs =
    clause.outputs.length === 0
      ? 'void'
      : clause.outputs.length === 1
        ? formatTypeExpr(domain, clause.outputs[0]!.type, null, clause)
        : `(${clause.outputs
            .map(p => (p.key ? `${p.key}: ` : '') + formatTypeExpr(domain, p.type, null, clause))
            .join(', ')})`
  return `${head}(${ins}): ${outs}`
}

/** 将整个 `TypeScheme` 格式化为类 TS 冒号风格文本。 */
export function formatScheme<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  scheme: TypeScheme<TConcrete>,
  separator = '\n',
): string {
  return scheme.clauses.map(c => formatClause(domain, c)).join(separator)
}

/** 提取端口 `TypeExpr` 引用的全部泛型参数槽位，生成可读集合约束描述供悬浮提示使用。 */
export function describeTypeExpr<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  expr: TypeExpr,
  clause: GenericClause,
): string | null {
  const usedSlots = new Set<number>()
  const visitAxis = (a: AxisExpr): void => {
    if (a.kind === 'axisVar') usedSlots.add(a.slot)
  }
  const visit = (e: TypeExpr): void => {
    switch (e.kind) {
      case 'void':
        return
      case 'product':
        for (const a of e.axes) visitAxis(a)
        return
      case 'union':
        for (const b of e.branches) visit(b)
        return
      case 'tuple':
        visitAxis(e.dim)
        visit(e.elem)
        return
    }
  }
  visit(expr)

  const parts: string[] = []
  for (const tp of clause.typeParams) {
    if (!usedSlots.has(tp.slot)) continue
    const axis = domain.axes[tp.axis]!
    const desc = axis.spec.describeMask
      ? axis.spec.describeMask(tp.mask)
      : maskToIndices(tp.mask)
          .map(idx => formatAxisValue(axis, idx))
          .join(' / ')
    parts.push(`${tp.name} ∈ {${desc}}`)
  }
  return parts.length > 0 ? parts.join('，') : null
}
