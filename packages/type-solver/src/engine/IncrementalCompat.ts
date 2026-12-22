/**
 * 拖线实时兼容端口增量探测器。
 * 结合三层加速：
 * 1. $O(V+E)$ 祖先/后代可达性遍历预剪枝全部成环候选；
 * 2. 复用基线求解结果，对单态/非重载/锁定目标节点走 $O(1)$ 转换矩阵查表快路径；
 * 3. 对多态目标节点仅沿其下游拓扑可达子图做局部增量重算，并在输出签名未变时立即提前返回。
 */

import type { TypeExpr } from '../ast/TypeAst'
import type { CompiledDomain } from '../domain/CompiledDomain'
import { isSingleClauseConcrete } from '../dsl/SignatureParser'
import type { SolvedNode, SolverEdge, SolverNode } from './Diagnostics'
import { solveGraphTypes, solveSingleNode } from './GraphTypeSolver'

/** 判断类型表达式是否包含联合或轴掩码歧义（存在歧义时不能直接走固定端口查表快路径）。 */
function hasUnionOrMaskExpr(expr: TypeExpr): boolean {
  switch (expr.kind) {
    case 'void':
      return false
    case 'union':
      return true
    case 'product':
      return expr.axes.some(a => a.kind === 'axisMask')
    case 'tuple':
      return expr.dim.kind === 'axisMask' || hasUnionOrMaskExpr(expr.elem)
  }
}

/** 判断节点重算前后输出端口的键与具体 `TypeId` 是否完全一致（用于提前截断下游重算）。 */
function outputsUnchanged<TConcrete extends string>(
  a: SolvedNode<TConcrete>,
  b: SolvedNode<TConcrete>,
): boolean {
  if (a.outputs.length !== b.outputs.length) return false
  for (let i = 0; i < a.outputs.length; i++) {
    const oa = a.outputs[i]!
    const ob = b.outputs[i]!
    if (oa.key !== ob.key || oa.typeId !== ob.typeId) return false
  }
  return true
}

/** 仅重算目标节点及其下游拓扑可达子图，验证替换单条入边后的整图类型合法性。 */
function validateEdgeIncrementally<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  nodeMap: ReadonlyMap<string, SolverNode<TConcrete>>,
  baseIncoming: ReadonlyMap<string, readonly SolverEdge[]>,
  baseOutgoing: ReadonlyMap<string, readonly SolverEdge[]>,
  baseResolved: ReadonlyMap<string, SolvedNode<TConcrete>>,
  newEdge: SolverEdge,
): boolean {
  const dstNode = nodeMap.get(newEdge.to)
  const srcSolved = baseResolved.get(newEdge.from)
  const dstBase = baseResolved.get(newEdge.to)
  if (!dstNode || !srcSolved || !dstBase) return false

  const srcOut = srcSolved.outputs.find(o => o.key === newEdge.output)
  if (!srcOut) return false

  // 快路径：仅当目标节点输出恒定不变、目标输入口不含 union/axisMask 歧义且无后置语义守卫时走 O(1) 转换矩阵查表
  const activeClause = dstNode.scheme.clauses[dstBase.bindings.clauseIndex]
  const guard = domain.spec.postUnifyGuard
  const hasPostGuard = Boolean(guard && activeClause && (activeClause.flags & guard.triggerFlags) !== 0)
  const hasAmbiguousInputs = Boolean(activeClause?.inputs.some(p => hasUnionOrMaskExpr(p.type)))
  const isFixedTarget =
    !hasPostGuard &&
    !hasAmbiguousInputs &&
    (!dstNode.overloadable || dstNode.locked !== undefined || isSingleClauseConcrete(dstNode.scheme))

  if (isFixedTarget) {
    const targetPort = dstBase.inputs.find(i => i.key === newEdge.input)
    if (!targetPort) return false
    return domain.convStatus[srcOut.typeId * domain.typeCount + targetPort.typeId]! !== 0
  }

  // 多态目标节点：先仅重算目标节点本身
  const dstEdges = (baseIncoming.get(newEdge.to) ?? []).filter(e => e.input !== newEdge.input)
  dstEdges.push(newEdge)

  const dstNext = solveSingleNode(domain, dstNode, dstEdges, baseResolved)
  if (!dstNext.ok) return false

  // 若目标节点所有输出类型均未发生变化，整条下游子图必然依旧合法，直接提前结束！
  if (outputsUnchanged(dstBase, dstNext.solved)) return true

  // 收集目标节点的下游可达子图，仅对该子图做 Kahn 拓扑增量重算
  const downstream = new Set<string>()
  const stack: string[] = [newEdge.to]
  while (stack.length > 0) {
    const cur = stack.pop()!
    const outs = baseOutgoing.get(cur)
    if (!outs) continue
    for (let i = 0; i < outs.length; i++) {
      const nextId = outs[i]!.to
      if (!downstream.has(nextId)) {
        downstream.add(nextId)
        stack.push(nextId)
      }
    }
  }
  if (downstream.size === 0) return true

  const localResolved = new Map<string, SolvedNode<TConcrete>>(baseResolved)
  localResolved.set(newEdge.to, dstNext.solved)

  // 计算下游子图内部入度并按拓扑序推进
  const inDeg = new Map<string, number>()
  for (const id of downstream) inDeg.set(id, 0)
  for (const id of downstream) {
    const ins = baseIncoming.get(id)
    if (!ins) continue
    for (let i = 0; i < ins.length; i++) {
      if (downstream.has(ins[i]!.from)) inDeg.set(id, inDeg.get(id)! + 1)
    }
  }

  const queue: string[] = []
  for (const [id, deg] of inDeg) {
    if (deg === 0) queue.push(id)
  }

  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    const res = solveSingleNode(domain, nodeMap.get(id)!, baseIncoming.get(id) ?? [], localResolved)
    if (!res.ok) return false
    localResolved.set(id, res.solved)
    const outs = baseOutgoing.get(id)
    if (!outs) continue
    for (let j = 0; j < outs.length; j++) {
      const nextId = outs[j]!.to
      if (!downstream.has(nextId)) continue
      const deg = inDeg.get(nextId)! - 1
      inDeg.set(nextId, deg)
      if (deg === 0) queue.push(nextId)
    }
  }

  return queue.length === downstream.size
}

/**
 * 计算画布中所有能与 `pending` 端口建立合法连线的异性端口键集合
 * （键格式 `in:${id}:${input}` / `out:${id}:${output ?? ''}`）。
 */
export function findCompatiblePorts<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  nodes: readonly SolverNode<TConcrete>[],
  edges: readonly SolverEdge[],
  pending: { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined },
  candidatePorts: readonly { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined }[],
): Set<string> {
  const result = new Set<string>()
  const pendingIsInput = pending.input !== undefined

  // 1. O(V+E) 预计算成环禁止集合
  const forbidden = new Set<string>([pending.id])
  const reachAdj = new Map<string, string[]>()
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    const a = pendingIsInput ? e.from : e.to
    const b = pendingIsInput ? e.to : e.from
    let list = reachAdj.get(a)
    if (!list) {
      list = []
      reachAdj.set(a, list)
    }
    list.push(b)
  }
  const stack = [pending.id]
  while (stack.length > 0) {
    const cur = stack.pop()!
    const neighbors = reachAdj.get(cur)
    if (!neighbors) continue
    for (let i = 0; i < neighbors.length; i++) {
      const next = neighbors[i]!
      if (!forbidden.has(next)) {
        forbidden.add(next)
        stack.push(next)
      }
    }
  }

  // 2. 先跑一次基线整图求解；若基线有效则走增量快路径，否则回退逐边整图校验
  const baseSolve = solveGraphTypes(domain, nodes, edges)
  if (!baseSolve.ok) {
    for (let i = 0; i < candidatePorts.length; i++) {
      const target = candidatePorts[i]!
      if (forbidden.has(target.id)) continue
      const edge: SolverEdge = pendingIsInput
        ? { from: target.id, output: target.output, to: pending.id, input: pending.input! }
        : { from: pending.id, output: pending.output, to: target.id, input: target.input! }
      const nextEdges = edges.filter(e => e.to !== edge.to || e.input !== edge.input)
      nextEdges.push(edge)
      if (solveGraphTypes(domain, nodes, nextEdges).ok) {
        result.add(
          target.input !== undefined
            ? `in:${target.id}:${target.input}`
            : `out:${target.id}:${target.output ?? ''}`,
        )
      }
    }
    return result
  }

  const nodeMap = new Map<string, SolverNode<TConcrete>>()
  const baseIncoming = new Map<string, SolverEdge[]>()
  const baseOutgoing = new Map<string, SolverEdge[]>()
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!
    nodeMap.set(n.id, n)
    baseIncoming.set(n.id, [])
    baseOutgoing.set(n.id, [])
  }
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!
    baseIncoming.get(e.to)?.push(e)
    baseOutgoing.get(e.from)?.push(e)
  }

  for (let i = 0; i < candidatePorts.length; i++) {
    const target = candidatePorts[i]!
    if (forbidden.has(target.id)) continue
    const edge: SolverEdge = pendingIsInput
      ? { from: target.id, output: target.output, to: pending.id, input: pending.input! }
      : { from: pending.id, output: pending.output, to: target.id, input: target.input! }

    if (validateEdgeIncrementally(domain, nodeMap, baseIncoming, baseOutgoing, baseSolve.resolved, edge)) {
      result.add(
        target.input !== undefined
          ? `in:${target.id}:${target.input}`
          : `out:${target.id}:${target.output ?? ''}`,
      )
    }
  }

  return result
}
