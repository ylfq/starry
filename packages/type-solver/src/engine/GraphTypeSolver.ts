/**
 * 通用输入驱动（纯前向）整图类型求解器。
 * 沿 Kahn 拓扑序自上游向下游单遍推进，通过预编译 LUT、紧凑 `Int32Array` 变量域
 * 与位标门控的领域后置守卫，在零领域耦合下保持极致求解速度。
 */

import {
  EMPTY_ENV,
  indexToBit,
  initClauseEnv,
  type ConcreteBindings,
  type FailureKind,
  type TypeId,
} from '../ast/TypeAst'
import { sharperFailure, type CompiledDomain } from '../domain/CompiledDomain'
import { resolveClausePort, unifyTypeExprs } from './BitmaskUnifier'
import { resolvePreferredPivotId, scoreLocalCandidate } from './CandidateScorer'
import { bindingPivot, enumerateClauseBindings, instantiateClausePorts } from './ClauseInstantiator'
import {
  buildForwardFailureDiagnostic,
  type AliveClause,
  type SolvedNode,
  type SolveResult,
  type SolverEdge,
  type SolverNode,
  type TypeDiagnostic,
} from './Diagnostics'

/** 将具体绑定冻结为仅含单个置位的紧凑变量域环境（供锁定签名或非自动重载节点使用）。 */
function freezeBindingToAlive<TConcrete extends string>(
  node: SolverNode<TConcrete>,
  binding: ConcreteBindings,
): AliveClause[] {
  const clause = node.scheme.clauses[binding.clauseIndex]
  if (!clause) return []
  const n = clause.typeParams.length
  if (n === 0) return [{ clauseIndex: binding.clauseIndex, env: EMPTY_ENV }]
  const env = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const tp = clause.typeParams[i]!
    const idx = binding.values[i]
    const mask = idx !== undefined ? indexToBit(idx) & tp.mask : tp.mask
    if (mask === 0) return []
    env[i] = mask
  }
  return [{ clauseIndex: binding.clauseIndex, env }]
}

/** 初始化节点的初始存活子句集合。 */
function initNodeClauses<TConcrete extends string>(node: SolverNode<TConcrete>): AliveClause[] {
  if (node.locked) return freezeBindingToAlive(node, node.locked)
  if (!node.overloadable && node.preferred) {
    const frozen = freezeBindingToAlive(node, node.preferred)
    if (frozen.length > 0) return frozen
  }
  return node.scheme.clauses.map((clause, clauseIndex) => ({
    clauseIndex,
    env: initClauseEnv(clause),
  }))
}

/** 单节点局部求解结果（供整图求解与增量兼容探测共享）。 */
export type SingleNodeSolveResult<TConcrete extends string> =
  | { readonly ok: true; readonly solved: SolvedNode<TConcrete> }
  | { readonly ok: false; readonly diagnostic: TypeDiagnostic }

/** 逐条合一节点全部已连线入边，收窄存活子句集合并收集具体入参映射。 */
function unifyIncomingEdges<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  incomingEdges: readonly SolverEdge[],
  resolvedUpstream: ReadonlyMap<string, SolvedNode<TConcrete>>,
  initialAlive: AliveClause[],
):
  | {
      readonly ok: true
      readonly alive: AliveClause[]
      readonly concreteInputs: Map<string, TConcrete>
      readonly concreteInputIds: Map<string, TypeId>
    }
  | { readonly ok: false; readonly diagnostic: TypeDiagnostic } {
  const msgs = domain.spec.messages
  const concreteInputs = new Map<string, TConcrete>()
  const concreteInputIds = new Map<string, TypeId>()
  let alive = initialAlive

  for (let eIdx = 0; eIdx < incomingEdges.length; eIdx++) {
    const edge = incomingEdges[eIdx]!
    const srcSolved = resolvedUpstream.get(edge.from)
    const srcOut = srcSolved?.outputs.find(o => o.key === edge.output)
    if (!srcOut) {
      return {
        ok: false,
        diagnostic: {
          code: 'PORT_MISSING',
          edge,
          message: msgs?.missingSourceOutput
            ? msgs.missingSourceOutput(edge.output)
            : `端口不兼容：上游节点不存在输出端口 ${edge.output ?? '输出'}`,
        },
      }
    }

    const emittedType = srcOut.type
    const emittedId = srcOut.typeId
    concreteInputs.set(edge.input, emittedType)
    concreteInputIds.set(edge.input, emittedId)
    const emittedExpr = domain.implicitExprById[emittedId]!

    const nextAlive: AliveClause[] = []
    let bestErr: FailureKind | null = null

    for (let i = 0; i < alive.length; i++) {
      const item = alive[i]!
      const clause = node.scheme.clauses[item.clauseIndex]!
      const tPort = resolveClausePort(domain, clause, 'in', edge.input, item.env)
      if (!tPort) {
        bestErr = sharperFailure(domain, bestErr, 'PORT_MISSING')
        continue
      }
      const res = unifyTypeExprs(domain, emittedExpr, EMPTY_ENV, tPort.expr, tPort.env)
      if (res.ok) {
        nextAlive.push({ clauseIndex: item.clauseIndex, env: res.inEnv })
      } else {
        bestErr = sharperFailure(domain, bestErr, res.reason)
      }
    }

    if (nextAlive.length === 0) {
      return {
        ok: false,
        diagnostic: buildForwardFailureDiagnostic(domain, edge, bestErr ?? 'SHAPE_MISMATCH', emittedType, node, alive),
      }
    }
    alive = nextAlive
  }

  return { ok: true, alive, concreteInputs, concreteInputIds }
}

/** 执行位标门控的领域专属后置收窄守卫（如 WGSL 严格全标量输入守卫）。 */
function applyPostUnifyGuard<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  incomingEdges: readonly SolverEdge[],
  alive: AliveClause[],
  concreteInputs: ReadonlyMap<string, TConcrete>,
  concreteInputIds: ReadonlyMap<string, TypeId>,
): { readonly ok: true; readonly alive: AliveClause[] } | { readonly ok: false; readonly diagnostic: TypeDiagnostic } {
  const guard = domain.spec.postUnifyGuard
  if (!guard || incomingEdges.length === 0) return { ok: true, alive }

  let anyTriggered = false
  for (let i = 0; i < alive.length; i++) {
    if ((node.scheme.clauses[alive[i]!.clauseIndex]!.flags & guard.triggerFlags) !== 0) {
      anyTriggered = true
      break
    }
  }
  if (!anyTriggered) return { ok: true, alive }

  const guarded: AliveClause[] = []
  let rejected: { code: FailureKind; message: string } | null = null
  for (let i = 0; i < alive.length; i++) {
    const item = alive[i]!
    const clause = node.scheme.clauses[item.clauseIndex]!
    if ((clause.flags & guard.triggerFlags) === 0) {
      guarded.push(item)
      continue
    }
    const out = guard.apply({ clause, env: item.env, concreteInputs, concreteInputIds })
    if (out.action === 'keep') guarded.push(item)
    else if (out.action === 'narrow') guarded.push({ clauseIndex: item.clauseIndex, env: out.env })
    else if (!rejected) rejected = { code: out.code, message: out.message }
  }
  if (guarded.length === 0) {
    return {
      ok: false,
      diagnostic: {
        code: rejected?.code ?? 'DIM_MISMATCH',
        edge: incomingEdges[0],
        message: rejected?.message ?? '维度不兼容：当前输入组合不满足领域约束',
      },
    }
  }
  return { ok: true, alive: guarded }
}

/** 在收窄后的存活域内枚举候选绑定并按预编译 LUT 打分选出最优具体绑定。 */
function selectBestCandidate<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  alive: readonly AliveClause[],
  concreteInputIds: ReadonlyMap<string, TypeId>,
): ConcreteBindings | null {
  const preferredPivotId = resolvePreferredPivotId(domain, node)
  const preferredFirstId =
    node.scheme.preferredFirst !== undefined ? (domain.typeToId.get(node.scheme.preferredFirst) ?? -1) : -1

  let best: ConcreteBindings | null = null
  let bestScore = Number.POSITIVE_INFINITY

  for (let i = 0; i < alive.length; i++) {
    const item = alive[i]!
    const clause = node.scheme.clauses[item.clauseIndex]!
    const cands = enumerateClauseBindings(clause, item.env)
    for (let j = 0; j < cands.length; j++) {
      const cand = cands[j]!
      const score = scoreLocalCandidate(domain, node, cand, concreteInputIds, preferredPivotId, preferredFirstId)
      if (score < bestScore) {
        bestScore = score
        best = cand
      }
    }
  }

  return best && Number.isFinite(bestScore) ? best : null
}

/**
 * 在所有上游入边均已求解完毕的前提下，对单个节点执行前向合一、可选领域守卫与候选评分单态化。
 */
export function solveSingleNode<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  incomingEdges: readonly SolverEdge[],
  resolvedUpstream: ReadonlyMap<string, SolvedNode<TConcrete>>,
): SingleNodeSolveResult<TConcrete> {
  const msgs = domain.spec.messages
  const initialAlive = initNodeClauses(node)
  if (initialAlive.length === 0) {
    return {
      ok: false,
      diagnostic: {
        code: 'PORT_MISSING',
        message: msgs?.noValidSignature ? msgs.noValidSignature(node.id) : `节点 ${node.id} 没有合法签名`,
      },
    }
  }

  const unified = unifyIncomingEdges(domain, node, incomingEdges, resolvedUpstream, initialAlive)
  if (!unified.ok) return unified

  const guarded = applyPostUnifyGuard(
    domain,
    node,
    incomingEdges,
    unified.alive,
    unified.concreteInputs,
    unified.concreteInputIds,
  )
  if (!guarded.ok) return guarded

  const best = selectBestCandidate(domain, node, guarded.alive, unified.concreteInputIds)
  if (!best) {
    return {
      ok: false,
      diagnostic: {
        code: 'SHAPE_MISMATCH',
        message: msgs?.noMatchingCandidate
          ? msgs.noMatchingCandidate(node.id)
          : `节点 ${node.id} 没有满足输入约束的签名`,
      },
    }
  }

  const clause = node.scheme.clauses[best.clauseIndex]!
  const ports = instantiateClausePorts(domain, clause, best)
  const pivot = bindingPivot(domain, clause, best, ports.inputs, ports.outputs)
  return {
    ok: true,
    solved: {
      id: node.id,
      clauseIndex: best.clauseIndex,
      clause,
      bindings: best,
      inputs: ports.inputs,
      outputs: ports.outputs,
      pivot,
    },
  }
}

/**
 * 执行整图输入驱动（纯前向）类型求解与约束校验：
 * 1. 检查重复节点、悬空边与重复输入端口；
 * 2. Kahn 拓扑排序与环路检测；
 * 3. 自上游向下游单遍调用 `solveSingleNode`，遇到冲突即刻返回精准诊断。
 */
export function solveGraphTypes<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  nodes: readonly SolverNode<TConcrete>[],
  edges: readonly SolverEdge[],
): SolveResult<TConcrete> {
  const msgs = domain.spec.messages
  const nodeMap = new Map<string, SolverNode<TConcrete>>()
  const incoming = new Map<string, SolverEdge[]>()
  const outgoing = new Map<string, SolverEdge[]>()

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!
    if (nodeMap.has(node.id)) {
      return {
        ok: false,
        diagnostic: {
          code: 'PORT_MISSING',
          message: msgs?.duplicateNode ? msgs.duplicateNode(node.id) : `重复的节点标识 ${node.id}`,
        },
      }
    }
    nodeMap.set(node.id, node)
    incoming.set(node.id, [])
    outgoing.set(node.id, [])
  }

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!
    const ins = incoming.get(edge.to)
    if (!ins || !nodeMap.has(edge.from)) {
      return {
        ok: false,
        diagnostic: { code: 'PORT_MISSING', edge, message: msgs?.missingNode ?? '连线引用了不存在的节点' },
      }
    }
    if (ins.some(e => e.input === edge.input)) {
      return {
        ok: false,
        diagnostic: {
          code: 'DUPLICATE_INPUT',
          edge,
          message: msgs?.duplicateInput ? msgs.duplicateInput(edge.input) : `输入端口 ${edge.input} 存在重复连接`,
        },
      }
    }
    ins.push(edge)
    outgoing.get(edge.from)!.push(edge)
  }

  // Kahn 拓扑排序与环路检测
  const inDegree = new Map<string, number>()
  const order: string[] = []
  for (let i = 0; i < nodes.length; i++) {
    const id = nodes[i]!.id
    const deg = incoming.get(id)!.length
    inDegree.set(id, deg)
    if (deg === 0) order.push(id)
  }
  for (let i = 0; i < order.length; i++) {
    const id = order[i]!
    const outs = outgoing.get(id)!
    for (let j = 0; j < outs.length; j++) {
      const to = outs[j]!.to
      const next = inDegree.get(to)! - 1
      inDegree.set(to, next)
      if (next === 0) order.push(to)
    }
  }
  if (order.length !== nodes.length) {
    return { ok: false, diagnostic: { code: 'CYCLE', message: msgs?.cycle ?? '无法连接：检测到循环引用' } }
  }

  const resolved = new Map<string, SolvedNode<TConcrete>>()

  for (let i = 0; i < order.length; i++) {
    const id = order[i]!
    const res = solveSingleNode(domain, nodeMap.get(id)!, incoming.get(id)!, resolved)
    if (!res.ok) return { ok: false, diagnostic: res.diagnostic }
    resolved.set(id, res.solved)
  }

  return { ok: true, resolved }
}
