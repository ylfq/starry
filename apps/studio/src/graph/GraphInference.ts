/**
 * 节点图与类型求解器的桥接层。
 * 负责整图前向类型推断、参数跨签名迁移、连线合法性校验、断线级联清理与拖线兼容端口查询。
 */

import { laneCount, normalizeLane } from '../math'
import type { ConcreteBindings, SolverNode, TypeDiagnostic } from '@starry/type-solver'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import type { Edge, GNode, Graph, NodeSignature, Params, PortType } from './GraphTypes'
import { definitionOf, inputsOf, isKind, nodeSignature, outputsOf, signatureOf } from './NodeCatalog'

/** 按目标签名迁移本地参数：标量自动广播到各分量，向量缺失分量补齐新签名默认值，并保留非端口配置参数。 */
export function adaptParamsForSignature(node: GNode, signature: NodeSignature): Params {
  const params: Params = {}
  const inputKeys = new Set<string>()
  for (const { key, type } of signature.inputs) {
    inputKeys.add(key)
    const fallback = signature.defaults[key]
    if (fallback === undefined) continue
    const original = node.params[key]
    // 颜色参数为十六进制字符串（如 `#rrggbb`），不可按数值通道转换，避免产生 `[NaN, NaN, NaN]`
    if (typeof fallback === 'string') {
      params[key] = typeof original === 'string' && /^#[a-f0-9]{6}$/i.test(original) ? original : fallback
      continue
    }
    const lane = (i: number) => {
      const value = Array.isArray(original) ? original[i] : original
      const initial = Array.isArray(fallback) ? fallback[i] : fallback
      return normalizeLane(Number(value ?? initial), type)
    }
    params[key] = laneCount(type) === 1 ? lane(0) : Array.from({ length: laneCount(type) }, (_, i) => lane(i))
  }
  for (const field of signature.params) {
    if (inputKeys.has(field.key)) continue
    const fallback = signature.defaults[field.key]
    if (fallback === undefined) continue
    const existing = node.params[field.key]
    if (field.type === 'tuple' && Array.isArray(fallback)) {
      const count = laneCount(field.valueType)
      params[field.key] = Array.from({ length: count }, (_, i) => {
        const raw = Array.isArray(existing) ? existing[i] : typeof existing === 'number' ? existing : undefined
        return normalizeLane(Number(raw ?? fallback[i] ?? 0), field.valueType)
      })
    } else if (field.type === 'range' && typeof fallback === 'number') {
      const raw = Array.isArray(existing) ? existing[0] : typeof existing === 'number' ? existing : typeof existing === 'boolean' ? (existing ? 1 : 0) : undefined
      params[field.key] = raw !== undefined ? normalizeLane(Number(raw), field.valueType ?? 'scalar') : fallback
    } else {
      params[field.key] = existing !== undefined && typeof existing === typeof fallback ? existing : fallback
    }
  }
  return params
}

/** 生成节点切换到目标具体签名后的派生意图视图，并恢复该签名曾保存的手动编辑值。 */
function withSignature(node: GNode, signature: NodeSignature): GNode {
  const base = nodeSignature(node)
  if (signature.id === base.id) return node
  return {
    ...node,
    signature: signature.id,
    params: { ...adaptParamsForSignature(node, signature), ...node.overloadParams?.[signature.id] },
  }
}

/** 将文档 `Graph` 中的全部节点转换为类型求解器所需的 `SolverNode` 列表（支持锁定单个节点签名）。 */
function buildSolverNodes(
  graph: Graph,
  lock?: { nodeId: string; bindings: ConcreteBindings },
): SolverNode<PortType>[] | null {
  const out: SolverNode<PortType>[] = []
  const seen = new Set<string>()
  for (const node of graph.nodes) {
    if (!isKind(node.kind) || seen.has(node.id)) return null
    seen.add(node.id)
    const def = definitionOf(node.kind)
    const preferred = signatureOf(node.kind, node.signature).bindings
    out.push({
      id: node.id,
      label: def.label,
      scheme: def.scheme,
      overloadable: def.overloadable,
      preferred,
      ...(lock && lock.nodeId === node.id ? { locked: lock.bindings } : {}),
    })
  }
  return out
}

/** 整图详细推断结果：成功返回单态化后的派生图，失败返回精确诊断对象。 */
export type ResolveGraphResult =
  | { readonly ok: true; readonly graph: Graph }
  | { readonly ok: false; readonly diagnostic: TypeDiagnostic }

/** 使用输入驱动（纯前向）类型求解器推断整张图，失败时返回精确的结构化类型诊断。 */
export function resolveGraphDetailed(graph: Graph): ResolveGraphResult {
  const solverNodes = buildSolverNodes(graph)
  if (!solverNodes) {
    return { ok: false, diagnostic: { code: 'PORT_MISSING', message: '节点图包含未知节点或重复标识' } }
  }
  const solved = wgslSolver.solve(solverNodes, graph.edges)
  if (!solved.ok) return { ok: false, diagnostic: solved.diagnostic }

  const nodes = graph.nodes.map(node => {
    const def = definitionOf(node.kind)
    const entry = solved.resolved.get(node.id)!
    const sig = def.instantiate(entry.bindings)
    return withSignature(node, sig)
  })
  return { ok: true, graph: { nodes, edges: graph.edges } }
}

/** 生成当前连线下的具体签名视图；保存、撤销和再次换线始终保留原始文档图。 */
export function resolveGraph(graph: Graph): Graph | null {
  const result = resolveGraphDetailed(graph)
  return result.ok ? result.graph : null
}

/** 返回在当前连线约束下，指定可手选节点可合法切换的全部签名 ID 列表。 */
export function compatibleSignatures(graph: Graph, nodeId: string): readonly string[] {
  const nodeIndex = graph.nodes.findIndex(n => n.id === nodeId)
  const node = nodeIndex >= 0 ? graph.nodes[nodeIndex] : undefined
  if (!node || !isKind(node.kind)) return []
  const def = definitionOf(node.kind)
  if (!def.isPolymorphic) return [def.defaultSignature.id]

  const candidates = def.selectableSignatures()
  // 孤立节点（如刚拖入画布尚未连线的新节点）无任何边约束，全部候选重载天然兼容，免去数十次全图类型求解
  const hasIncidentEdge = graph.edges.some(e => e.from === nodeId || e.to === nodeId)
  if (!hasIncidentEdge) {
    return candidates.map(sig => sig.id)
  }

  // 复用同一次构建的求解节点数组，仅在循环内替换当前节点的锁定绑定，避免重复扫描整图
  const baseSolverNodes = buildSolverNodes(graph)
  if (!baseSolverNodes) return []
  const targetSolverIndex = baseSolverNodes.findIndex(n => n.id === nodeId)
  if (targetSolverIndex < 0) return []
  const targetBase = baseSolverNodes[targetSolverIndex]!

  const result: string[] = []
  for (let i = 0; i < candidates.length; i++) {
    const sig = candidates[i]!
    const trialNodes = baseSolverNodes.slice()
    trialNodes[targetSolverIndex] = { ...targetBase, locked: sig.bindings }
    if (wgslSolver.solve(trialNodes, graph.edges).ok) {
      result.push(sig.id)
    }
  }
  return result
}

/** 建立连线的校验结果：成功返回更新后的边列表，失败返回中文诊断原因。 */
export type ConnectResult =
  | { readonly ok: true; readonly edges: Edge[] }
  | { readonly ok: false; readonly diagnostic: TypeDiagnostic }

/** 尝试建立连线并校验整张图的严格类型约束；失败时返回具体报错原因。 */
export function tryConnectEdges(
  graph: Graph,
  from: string,
  to: string,
  input: string,
  output?: string,
): ConnectResult {
  const edges = graph.edges.filter(e => e.to !== to || e.input !== input)
  edges.push(output === undefined ? { from, to, input } : { from, to, input, output })
  const check = resolveGraphDetailed({ nodes: graph.nodes, edges })
  return check.ok ? { ok: true, edges } : { ok: false, diagnostic: check.diagnostic }
}

/** 生成已通过整图校验的连线列表；校验失败时返回 `null`。 */
export function connectedEdges(
  graph: Graph,
  from: string,
  to: string,
  input: string,
  output?: string,
): Edge[] | null {
  const res = tryConnectEdges(graph, from, to, input, output)
  return res.ok ? res.edges : null
}

/** 判断指定源输出端口与目标输入端口之间是否允许建立合法连线。 */
export function canConnect(graph: Graph, from: string, to: string, input: string, output?: string): boolean {
  return tryConnectEdges(graph, from, to, input, output).ok
}

/**
 * 断线后清理因上游输出类型回退而失效的下游连线。
 * 按前向拓扑顺序循环剔除报错边，确保整图始终满足严格 WGSL 类型约束。
 */
export function pruneInvalidEdges(graph: Graph): Edge[] {
  let edges = graph.edges.slice()
  for (let guard = 0; guard <= graph.edges.length; guard++) {
    const check = resolveGraphDetailed({ nodes: graph.nodes, edges })
    if (check.ok) return edges
    const bad = check.diagnostic.edge
    if (!bad) return edges
    const next = edges.filter(
      e => !(e.from === bad.from && e.to === bad.to && e.input === bad.input && e.output === bad.output),
    )
    if (next.length === edges.length) return edges
    edges = next
  }
  return edges
}

/**
 * 拖线实时辅助：计算当前画布中所有能与 `pending` 端口合法连接的异性端口键集合。
 * 约束求解使用原始图 `sourceGraph` 保持偏好基线一致，候选端口列表取自渲染视图 `renderedGraph`。
 * 返回键格式为 `in:${nodeId}:${input}` 或 `out:${nodeId}:${output ?? ''}`。
 */
export function compatiblePortsFor(
  sourceGraph: Graph,
  pending: { id: string; input?: string | undefined; output?: string | undefined },
  renderedGraph: Graph = sourceGraph,
): Set<string> {
  const solverNodes = buildSolverNodes(sourceGraph)
  if (!solverNodes) return new Set()
  const pendingIsInput = pending.input !== undefined
  const candidates: { id: string; input?: string | undefined; output?: string | undefined }[] = []

  for (const node of renderedGraph.nodes) {
    if (node.id === pending.id || !isKind(node.kind)) continue
    if (pendingIsInput) {
      for (const out of outputsOf(node)) {
        candidates.push({ id: node.id, output: out.key })
      }
    } else {
      for (const inp of inputsOf(node)) {
        candidates.push({ id: node.id, input: inp.key })
      }
    }
  }

  return wgslSolver.findCompatiblePorts(solverNodes, sourceGraph.edges, pending, candidates)
}
