/**
 * 通用有向节点图邻接索引与拓扑依赖分析算法（无领域类型假设）。
 */

import type { BaseGraph, BaseGraphEdge, BaseGraphNode } from './GraphModel'

/** 节点图双向邻接索引结构。 */
export interface GraphAdjacencyIndex<
  TNode extends BaseGraphNode = BaseGraphNode,
  TEdge extends BaseGraphEdge = BaseGraphEdge,
> {
  readonly nodes: Map<string, TNode>
  readonly incoming: Map<string, Map<string, TEdge>>
  readonly outgoing: Map<string, Set<string>>
}

/**
 * 为节点图建立快速前向与反向邻接索引。
 * 可选传入 `acceptEdge` 谓词按宿主领域规则过滤失效连线。
 */
export function indexGraphAdjacency<
  TNode extends BaseGraphNode,
  TEdge extends BaseGraphEdge,
>(
  graph: BaseGraph<TNode, TEdge>,
  acceptEdge?: (edge: TEdge, nodes: ReadonlyMap<string, TNode>) => boolean,
): GraphAdjacencyIndex<TNode, TEdge> {
  const nodes = new Map<string, TNode>()
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i]!
    nodes.set(n.id, n)
  }
  const incoming = new Map<string, Map<string, TEdge>>()
  const outgoing = new Map<string, Set<string>>()

  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!
    if (!nodes.has(edge.to) || !nodes.has(edge.from)) continue
    if (acceptEdge && !acceptEdge(edge, nodes)) continue

    let inputs = incoming.get(edge.to)
    if (!inputs) {
      inputs = new Map()
      incoming.set(edge.to, inputs)
    }
    inputs.set(edge.input, edge)

    let targets = outgoing.get(edge.from)
    if (!targets) {
      targets = new Set()
      outgoing.set(edge.from, targets)
    }
    targets.add(edge.to)
  }

  return { nodes, incoming, outgoing }
}

/** 收集目标节点的所有上游祖先节点标识（不含目标自身，按字典序稳定返回）。 */
export function collectAncestors<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  index: GraphAdjacencyIndex<TNode, TEdge>,
  targetId: string,
): string[] {
  const visited = new Set<string>()
  const pending: string[] = []
  for (const edge of index.incoming.get(targetId)?.values() ?? []) pending.push(edge.from)
  while (pending.length > 0) {
    const id = pending.pop()!
    if (id === targetId || visited.has(id) || !index.nodes.has(id)) continue
    visited.add(id)
    for (const edge of index.incoming.get(id)?.values() ?? []) pending.push(edge.from)
  }
  return [...visited].sort()
}

/** 收集指定起始节点集合影响到的所有节点标识（包含自身及全部传递下游节点）。 */
export function collectAffectedDescendants<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  index: GraphAdjacencyIndex<TNode, TEdge>,
  roots: Iterable<string>,
): Set<string> {
  const visited = new Set<string>()
  const pending = [...roots]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (visited.has(id) || !index.nodes.has(id)) continue
    visited.add(id)
    for (const next of index.outgoing.get(id) ?? []) pending.push(next)
  }
  return visited
}

/**
 * 计算目标节点及其全部上游祖先子图的稳定结构缓存键。
 * 节点结构指纹（如 `signatureId`）由宿主通过 `nodeFingerprint` 注入。
 */
export function computeSubgraphKey<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  index: GraphAdjacencyIndex<TNode, TEdge>,
  targetId: string,
  nodeFingerprint: (node: TNode) => string,
): string {
  if (!index.nodes.has(targetId)) return JSON.stringify([targetId])
  const anc = collectAncestors(index, targetId)
  const scope = new Set<string>([targetId, ...anc])
  const sortedScope = [...scope].sort()
  const nodeEntries = sortedScope.map(id => {
    const node = index.nodes.get(id)!
    const fp = nodeFingerprint(node)
    const connectedInputs = [...(index.incoming.get(id)?.keys() ?? [])].sort()
    return [id, node.kind, fp, connectedInputs] as const
  })
  const edgesWithin: [string, string | undefined, string, string][] = []
  for (let i = 0; i < sortedScope.length; i++) {
    const id = sortedScope[i]!
    const inputs = index.incoming.get(id)
    if (!inputs) continue
    for (const key of [...inputs.keys()].sort()) {
      const e = inputs.get(key)!
      if (scope.has(e.from)) edgesWithin.push([e.from, e.output, e.to, e.input])
    }
  }
  return JSON.stringify([targetId, nodeEntries, edgesWithin])
}

/** 判断目标节点自身或其任意上游祖先是否满足指定谓词。 */
export function hasMatchingAncestor<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  index: GraphAdjacencyIndex<TNode, TEdge>,
  targetId: string,
  predicate: (node: TNode) => boolean,
): boolean {
  const pending = [targetId]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = index.nodes.get(id)
    if (node && predicate(node)) return true
    for (const edge of index.incoming.get(id)?.values() ?? []) pending.push(edge.from)
  }
  return false
}
