/**
 * 预编译 LUT 驱动的节点局部候选绑定代价评分器。
 * 全部隐式转换罚分、偏好结构距离和平局权重均通过紧凑 TypedArray $O(1)$ 查表获取，零堆分配。
 */

import type { ConcreteBindings, TypeId } from '../ast/TypeAst'
import type { CompiledDomain } from '../domain/CompiledDomain'
import { bindingPivot, instantiateClausePorts } from './ClauseInstantiator'
import type { SolverNode } from './Diagnostics'

/** 判断候选绑定是否与偏好绑定在子句及全部参数槽取值上完全一致。 */
function bindingMatchesPreferred(candidate: ConcreteBindings, preferred: ConcreteBindings): boolean {
  if (candidate.clauseIndex !== preferred.clauseIndex) return false
  const a = candidate.values
  const b = preferred.values
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** 预先计算当前节点偏好的 `pivotTypeId`（每个节点求解仅计算一次，避免在候选循环中重复展开）。 */
export function resolvePreferredPivotId<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
): TypeId {
  if (!node.preferred) return -1
  const prefClause = node.scheme.clauses[node.preferred.clauseIndex]
  if (!prefClause) return -1
  const prefPorts = instantiateClausePorts(domain, prefClause, node.preferred)
  const prefPivot = bindingPivot(domain, prefClause, node.preferred, prefPorts.inputs, prefPorts.outputs)
  return prefPivot !== undefined ? (domain.typeToId.get(prefPivot) ?? -1) : -1
}

/**
 * 为单个候选具体绑定打分（分值越低越优先；存在不合法转换时返回 `+Infinity`）：
 * 1. 隐式转换总罚分（通过 `domain.convPenalty[srcId * K + dstId]` 常数时间累加）；
 * 2. 偏好保真奖励/距离罚分（通过 `domain.distanceLut[pivotId * K + prefPivotId]` 查表）；
 * 3. 确定性平局打破（`clauseIndex` 权重 + `domain.tieBreakLut[pivotId]`）。
 */
export function scoreLocalCandidate<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  binding: ConcreteBindings,
  concreteInputIds: ReadonlyMap<string, TypeId>,
  preferredPivotId: TypeId,
  preferredFirstId: TypeId,
): number {
  const clause = node.scheme.clauses[binding.clauseIndex]!
  const ports = instantiateClausePorts(domain, clause, binding)
  const K = domain.typeCount
  const convPenalty = domain.convPenalty

  // 1. 隐式转换代价累加（O(入边数)，零对象分配）
  let conversionCost = 0
  for (const [inputKey, srcId] of concreteInputIds) {
    let dstId = -1
    for (let i = 0; i < ports.inputs.length; i++) {
      if (ports.inputs[i]!.key === inputKey) {
        dstId = ports.inputs[i]!.typeId
        break
      }
    }
    if (dstId < 0) return Number.POSITIVE_INFINITY
    const cellPenalty = convPenalty[srcId * K + dstId]!
    if (!Number.isFinite(cellPenalty)) return Number.POSITIVE_INFINITY
    conversionCost += cellPenalty
  }

  const pivot = bindingPivot(domain, clause, binding, ports.inputs, ports.outputs)
  const pivotId = pivot !== undefined ? (domain.typeToId.get(pivot) ?? -1) : -1
  const scoring = domain.scoring

  // 2. 用户偏好与默认首态保真
  let prefScore = 0
  if (node.preferred && bindingMatchesPreferred(binding, node.preferred)) {
    prefScore = scoring.exactPreferredBonus
  } else if (preferredPivotId >= 0 && pivotId >= 0) {
    prefScore = domain.distanceLut[pivotId * K + preferredPivotId]! * scoring.distanceMultiplier
  } else if (!node.preferred && preferredFirstId >= 0 && pivotId === preferredFirstId) {
    prefScore = scoring.preferredFirstBonus
  }

  // 3. 确定性平局打破
  const tieBreak = pivotId >= 0 ? domain.tieBreakLut[pivotId]! : 0
  return conversionCost + prefScore + binding.clauseIndex * scoring.clauseIndexWeight + tieBreak
}
