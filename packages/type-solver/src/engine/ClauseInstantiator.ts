/**
 * 通用泛型子句单态化求值器、变长端口展开、候选绑定 DFS 枚举、代表 `pivot` 与稳定 `signatureId` 生成。
 */

import {
  EMPTY_ENV,
  firstBitIndex,
  indexToBit,
  maskToIndices,
  type AxisExpr,
  type ConcreteBindings,
  type GenericClause,
  type TypeExpr,
  type TypeId,
  type TypeScheme,
  type VarEnv,
} from '../ast/TypeAst'
import { packTypeKey, type CompiledDomain } from '../domain/CompiledDomain'
import type { ConcretePortPair } from '../domain/TypeDomainSpec'
import { unifyTypeExprs } from './BitmaskUnifier'

/** 在具体绑定下求值单个轴表达式的确定取值下标（0-based）。 */
function evalConcreteAxis(expr: AxisExpr, bindings: ConcreteBindings): number {
  if (expr.kind === 'axisConst') return expr.valueIndex
  if (expr.kind === 'axisVar') return bindings.values[expr.slot] ?? 0
  const idx = firstBitIndex(expr.mask)
  return idx >= 0 ? idx : 0
}

/** 在具体绑定下将通用 `TypeExpr` 求值为领域具体 `TypeId`。 */
export function evaluateTypeExprId<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  expr: TypeExpr,
  bindings: ConcreteBindings,
): TypeId {
  switch (expr.kind) {
    case 'product': {
      const axisValues: number[] = new Array(domain.axisCount)
      for (let i = 0; i < domain.axisCount; i++) {
        axisValues[i] = evalConcreteAxis(expr.axes[i]!, bindings)
      }
      const id = domain.packedToId.get(packTypeKey(expr.family, axisValues))
      if (id !== undefined) return id
      const concrete = domain.spec.decodeConcrete(expr.family, axisValues)
      return domain.typeToId.get(concrete) ?? 0
    }
    case 'union': {
      let best = expr.branches[0]!
      let bestPriority = -1
      for (let i = 0; i < expr.branches.length; i++) {
        const b = expr.branches[i]!
        const prio = b.kind === 'product' ? (domain.ctorPriority.get(b.ctor) ?? 0) : -1
        if (prio > bestPriority) {
          bestPriority = prio
          best = b
        }
      }
      return evaluateTypeExprId(domain, best, bindings)
    }
    case 'tuple':
      return evaluateTypeExprId(domain, expr.elem, bindings)
    case 'void':
      return 0
  }
}

/** 在具体绑定下将通用 `TypeExpr` 求值为领域具体类型字符串。 */
export function evaluateTypeExpr<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  expr: TypeExpr,
  bindings: ConcreteBindings,
): TConcrete {
  return domain.idToType[evaluateTypeExprId(domain, expr, bindings)]!
}

/** 在具体绑定下展开单条泛型子句的全部具体输入/输出端口（包含变长 `Tuple` 展开）。 */
export function instantiateClausePorts<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  bindings: ConcreteBindings,
): {
  readonly inputs: (ConcretePortPair<TConcrete> & { readonly key: string })[]
  readonly outputs: ConcretePortPair<TConcrete>[]
} {
  const variadic = domain.spec.variadic
  const inputs: (ConcretePortPair<TConcrete> & { readonly key: string })[] = []
  for (let i = 0; i < clause.inputs.length; i++) {
    const port = clause.inputs[i]!
    if (port.variadic && port.type.kind === 'tuple' && variadic) {
      const count = variadic.axisIndexToCount(evalConcreteAxis(port.type.dim, bindings))
      const elemTypeId = evaluateTypeExprId(domain, port.type.elem, bindings)
      const elemType = domain.idToType[elemTypeId]!
      for (let lane = 0; lane < count; lane++) {
        inputs.push({
          key: variadic.indexToKey(lane, 'in', port.type.elem),
          type: elemType,
          typeId: elemTypeId,
          laneIndex: lane,
        })
      }
    } else if (port.key !== undefined) {
      const typeId = evaluateTypeExprId(domain, port.type, bindings)
      inputs.push({ key: port.key, type: domain.idToType[typeId]!, typeId })
    }
  }

  const outputs: ConcretePortPair<TConcrete>[] = []
  for (let i = 0; i < clause.outputs.length; i++) {
    const port = clause.outputs[i]!
    if (port.variadic && port.type.kind === 'tuple' && variadic) {
      const count = variadic.axisIndexToCount(evalConcreteAxis(port.type.dim, bindings))
      const elemTypeId = evaluateTypeExprId(domain, port.type.elem, bindings)
      const elemType = domain.idToType[elemTypeId]!
      for (let lane = 0; lane < count; lane++) {
        outputs.push({
          key: variadic.indexToKey(lane, 'out', port.type.elem),
          type: elemType,
          typeId: elemTypeId,
          laneIndex: lane,
        })
      }
    } else {
      const typeId = evaluateTypeExprId(domain, port.type, bindings)
      outputs.push({
        ...(port.key !== undefined ? { key: port.key } : {}),
        type: domain.idToType[typeId]!,
        typeId,
      })
    }
  }

  return { inputs, outputs }
}

/** 由槽位取值数组构建带参数名映射的 `ConcreteBindings`。 */
export function buildBindings<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  values: readonly number[],
): ConcreteBindings {
  const named = new Map<string, string>()
  for (let i = 0; i < clause.typeParams.length; i++) {
    const tp = clause.typeParams[i]!
    const idx = values[i]!
    named.set(tp.name, domain.axes[tp.axis]!.spec.values[idx]!)
  }
  return { clauseIndex: clause.index, values: values.slice(), named }
}

/** 按指定紧凑变量域（未传时取子句初始声明掩码）DFS 枚举单条子句的全部具体绑定。 */
export function enumerateClauseBindings<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  env?: VarEnv,
): ConcreteBindings[] {
  const params = clause.typeParams
  if (params.length === 0) {
    return [{ clauseIndex: clause.index, values: [], named: new Map() }]
  }

  const results: ConcreteBindings[] = []
  const current: number[] = new Array(params.length)

  function dfs(slot: number): void {
    if (slot === params.length) {
      results.push(buildBindings(domain, clause, current))
      return
    }
    const tp = params[slot]!
    const mask = env ? env[slot]! : tp.mask
    const indices = maskToIndices(mask)
    for (let i = 0; i < indices.length; i++) {
      current[slot] = indices[i]!
      dfs(slot + 1)
    }
  }

  dfs(0)
  return results
}

/** 枚举整个 `TypeScheme` 所有子句的合法具体绑定列表。 */
export function enumerateSchemeBindings<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  scheme: TypeScheme<TConcrete>,
): ConcreteBindings[] {
  const out: ConcreteBindings[] = []
  for (let i = 0; i < scheme.clauses.length; i++) {
    out.push(...enumerateClauseBindings(domain, scheme.clauses[i]!))
  }
  return out
}

/** 计算类型方案的默认首态绑定（命中 `preferredFirst` 时优先取之，否则取首条子句各参数首置位）。 */
export function computeDefaultBindings<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  scheme: TypeScheme<TConcrete>,
): ConcreteBindings {
  if (scheme.preferredFirst !== undefined) {
    for (const b of enumerateSchemeBindings(domain, scheme)) {
      const clause = scheme.clauses[b.clauseIndex]!
      const ports = instantiateClausePorts(domain, clause, b)
      const pivot = bindingPivot(domain, clause, b, ports.inputs, ports.outputs)
      if (pivot === scheme.preferredFirst) return b
    }
  }
  const clause = scheme.clauses[0]!
  const values: number[] = new Array(clause.typeParams.length)
  for (let i = 0; i < clause.typeParams.length; i++) {
    const idx = firstBitIndex(clause.typeParams[i]!.mask)
    values[i] = idx >= 0 ? idx : 0
  }
  return buildBindings(domain, clause, values)
}

/** 检查具体类型能否合法匹配单态化后端口的 `TypeExpr`。 */
export function concreteMatchesPortExpr<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  emitted: TConcrete,
  portExpr: TypeExpr,
  bindings: ConcreteBindings,
): boolean {
  const emittedId = domain.typeToId.get(emitted)
  if (emittedId === undefined) return false
  const emittedExpr = domain.exactExprById[emittedId]!
  const fixedEnv = new Int32Array(bindings.values.length)
  for (let i = 0; i < bindings.values.length; i++) {
    fixedEnv[i] = indexToBit(bindings.values[i]!)
  }
  return unifyTypeExprs(domain, emittedExpr, EMPTY_ENV, portExpr, fixedEnv).ok
}

/** 提取一条具体绑定的代表主类型（`pivot`），支持领域自定义覆写。 */
export function bindingPivot<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  bindings: ConcreteBindings,
  inputs: readonly ConcretePortPair<TConcrete>[],
  outputs: readonly ConcretePortPair<TConcrete>[],
): TConcrete | undefined {
  if (domain.spec.computePivot) {
    return domain.spec.computePivot(clause, bindings, inputs, outputs)
  }
  if (clause.variadicOutputs && clause.inputs[0]) {
    return evaluateTypeExpr(domain, clause.inputs[0].type, bindings)
  }
  if (clause.variadicInputs && outputs[0]) {
    return outputs[0].type
  }
  return outputs[0]?.type ?? inputs[0]?.type
}

/** 生成稳定且与文档格式兼容的 `signatureId`。 */
export function canonicalSignatureId<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  totalClauses: number,
  inputs: readonly ConcretePortPair<TConcrete>[],
  outputs: readonly ConcretePortPair<TConcrete>[],
  pivot: TConcrete | undefined,
  style?: string,
): string {
  if (domain.spec.canonicalSignatureId) {
    return domain.spec.canonicalSignatureId({ clause, totalClauses, inputs, outputs, pivot, style })
  }
  if (style === 'default' || (totalClauses === 1 && clause.typeParams.length === 0)) {
    return 'default'
  }
  if (style === 'pivot' && pivot !== undefined) return pivot
  if (clause.variadicInputs || clause.variadicOutputs) {
    return pivot ?? outputs[0]?.type ?? inputs[0]?.type ?? 'default'
  }
  const out = outputs[0]?.type
  if (out !== undefined && inputs.length > 0 && inputs.every(p => p.type === out)) {
    return out
  }
  if (outputs.length > 1 && pivot !== undefined) return pivot
  return `${inputs.map(p => p.type).join(',')}->${out ?? 'void'}`
}
