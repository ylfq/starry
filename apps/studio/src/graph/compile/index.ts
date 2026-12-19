/**
 * 按需驱动的有向无环图（DAG）着色器表达式编译器。
 * 支持单通道编译、共享记忆化表的多通道编译会话以及自定义纯运算聚合节点的递归嵌套编译。
 */

import { components } from '../../math'
import {
  AGGREGATE_OUTPUT_KIND,
  registerAggregateSubgraphCompiler,
  withAggregateInterface,
  wrapOpsForAggregate,
  type AggregateNodeDef,
} from '../AggregateNodes'
import { indexGraph, type GraphIndex } from '../GraphTopology'
import type { Edge, Graph, NodeCompileContext, PortType } from '../GraphTypes'
import { definitionOf, nodeSignature, outputTypeOf } from '../NodeCatalog'
import { createInputs, type InputSource, type NodeInputs } from './NodeInputs'
import { isSplitOutput, splitOutput, type NodeOutput, type ShaderOps } from './ShaderOperations'

/** 判断输入源是已构建的 `GraphIndex` 还是原始 `Graph`。 */
function isGraphIndex(source: Graph | GraphIndex): source is GraphIndex {
  return 'incoming' in source
}

/** 编译会话可选聚合执行上下文。 */
export interface CompileSessionOptions<T> {
  /** 为真时禁用未连线时对着色器 UV/属性的隐式回退（纯运算聚合上下文）。 */
  pureContext?: boolean | undefined
  /** 向专属 `aggregateInput` 节点注入的端口实参表达式表。 */
  aggregateInputs?: ReadonlyMap<string, T> | undefined
  /** 正在递归展开中的聚合定义 ID 集合（防止循环引用导致栈溢出）。 */
  activeAggregates?: ReadonlySet<string> | undefined
}

/** 共享同一份节点输出记忆化缓存的编译会话（适用于单阶段多通道材质节点编译）。 */
export interface CompileSession<T> {
  /** 编译并读取目标节点的整体输出或指定端口通道。 */
  evalOutput: (targetId: string, targetOutput?: string) => T
  /** 为目标节点构造共享当前记忆化表的强类型输入读取器（供多通道材质终点直接读取各物理槽位）。 */
  createNodeInputs: (targetId: string) => NodeInputs<T> | null
}

/** 创建共享记忆化表 `outputs` 的编译会话；同一会话内的公共祖先节点仅求值一次并绑定 `VarNode`。 */
export function createCompileSession<T>(
  source: Graph | GraphIndex,
  ops: ShaderOps<T>,
  uv: T,
  seconds: T,
  options?: CompileSessionOptions<T>,
): CompileSession<T> {
  const { nodes, incoming } = isGraphIndex(source) ? source : indexGraph(source)
  const outputs = new Map<string, NodeOutput<T>>()
  const active = new Set<string>()
  const pureContext = options?.pureContext === true
  const aggregateInputs = options?.aggregateInputs
  const activeAggregates = options?.activeAggregates

  /** 从节点编译产物中提取指定输出端口（无端口键取整体值；有端口键取拆分通道或向量分量）。 */
  function readOutput(result: NodeOutput<T>, output: string | undefined, emitted: PortType): T {
    if (output === undefined) return isSplitOutput(result) ? result.value : result
    if (isSplitOutput(result)) return result.lanes[output] ?? ops.zero(emitted)
    const index = (components as readonly string[]).indexOf(output)
    return index >= 0 ? ops.comp(result, components[index]!) : ops.zero(emitted)
  }

  /** 读取单条入边对应的上游输出值（命中递归环路保护集合时安全回退零值）。 */
  function readEdge(edge: Edge, emitted: PortType): T {
    if (active.has(edge.from)) return ops.zero(emitted)
    return readOutput(compile(edge.from), edge.output, emitted)
  }

  /** 收集指定节点所有合法入边的已编译表达式源。 */
  function collectSources(id: string): Map<string, InputSource<T>> {
    const sources = new Map<string, InputSource<T>>()
    for (const [key, edge] of incoming.get(id) ?? []) {
      const emitted = outputTypeOf(nodes.get(edge.from), edge.output) ?? 'scalar'
      sources.set(key, { value: readEdge(edge, emitted), type: emitted })
    }
    return sources
  }

  /** 递归记忆化编译单个节点，构造其强类型输入集合并调用签名或节点级编译器。 */
  function compile(id: string): NodeOutput<T> {
    const cached = outputs.get(id)
    if (cached !== undefined) return cached
    const node = nodes.get(id)
    if (!node) return ops.zero('color')
    active.add(id)
    const sources = collectSources(id)
    const definition = definitionOf(node.kind)
    const signature = nodeSignature(node)
    const inputs = createInputs(node, signature, ops, sources)
    const compiler = signature.compile ?? definition.compile
    const out = compiler({
      node,
      signature,
      uv,
      time: seconds,
      ops,
      inputs,
      ...(pureContext ? { pureContext: true } : {}),
      ...(aggregateInputs ? { aggregateInputs } : {}),
      ...(activeAggregates ? { activeAggregates } : {}),
    })
    active.delete(id)
    outputs.set(id, out)
    return out
  }

  return {
    evalOutput(targetId: string, targetOutput?: string): T {
      const emitted = outputTypeOf(nodes.get(targetId), targetOutput) ?? 'scalar'
      return readOutput(compile(targetId), targetOutput, emitted)
    },
    createNodeInputs(targetId: string): NodeInputs<T> | null {
      const node = nodes.get(targetId)
      if (!node) return null
      active.add(targetId)
      const sources = collectSources(targetId)
      active.delete(targetId)
      const signature = nodeSignature(node)
      return createInputs(node, signature, ops, sources)
    },
  }
}

/**
 * 递归编译单个自定义聚合节点实例：
 * 在完全隔离的纯运算上下文中求值内部子图，将外层传入的实参注入专属 `aggregateInput`，
 * 再读取专属 `aggregateOutput` 的各个输出端口组装为多通道 `SplitOutput`。
 */
function compileAggregateSubgraph<T>(
  def: AggregateNodeDef,
  ctx: NodeCompileContext<T>,
  boundInputs: ReadonlyMap<string, T>,
): NodeOutput<T> {
  const prevActive = ctx.activeAggregates
  if (prevActive?.has(def.id)) {
    const fallbackLanes: Record<string, T> = {}
    for (const out of def.outputs) fallbackLanes[out.key] = ctx.ops.zero(out.type)
    const primary = def.outputs[0] ? fallbackLanes[def.outputs[0].key]! : ctx.ops.zero('color')
    return splitOutput(primary, fallbackLanes)
  }

  const nextActive = new Set(prevActive ?? [])
  nextActive.add(def.id)
  const scopedOps = wrapOpsForAggregate(ctx.ops)

  return withAggregateInterface(def, () => {
    const innerIndex = indexGraph(def.graph)
    const aggOutNode = def.graph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND)
    const innerSession = createCompileSession(
      innerIndex,
      scopedOps,
      scopedOps.zero('uv'),
      scopedOps.n(0),
      {
        pureContext: true,
        aggregateInputs: boundInputs,
        activeAggregates: nextActive,
      },
    )

    const outInputs = aggOutNode ? innerSession.createNodeInputs(aggOutNode.id) : null
    const lanes: Record<string, T> = {}
    let primary: T | undefined
    for (const port of def.outputs) {
      const raw = outInputs ? outInputs.input(port.key, scopedOps.zero(port.type)) : scopedOps.zero(port.type)
      const bound = scopedOps.let(raw)
      lanes[port.key] = bound
      if (primary === undefined) primary = bound
    }
    return splitOutput(primary ?? scopedOps.zero('color'), lanes)
  })
}

registerAggregateSubgraphCompiler(compileAggregateSubgraph)

/**
 * 从目标节点逆向收集依赖，按上游到下游顺序调用各节点（及当前解析签名）的 `compile` 构造表达式图。
 * 拆分节点产出多通道 `lanes`，其余所有节点沿整条链路直接传递强类型原生值 `T`。
 */
export function compileGraph<T>(
  source: Graph | GraphIndex,
  targetId: string,
  ops: ShaderOps<T>,
  uv: T,
  seconds: T,
  targetOutput?: string,
  options?: CompileSessionOptions<T>,
): T {
  return createCompileSession(source, ops, uv, seconds, options).evalOutput(targetId, targetOutput)
}
