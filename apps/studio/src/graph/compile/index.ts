/**
 * 按需驱动的有向无环图（DAG）着色器表达式编译器。
 * 支持单通道编译与共享记忆化表的多通道编译会话（避免多端口 PBR 终点对共享上游噪声/运算重复求值）。
 */

import { components } from '../../math'
import { indexGraph, type GraphIndex } from '../GraphTopology'
import type { Edge, Graph, PortType } from '../GraphTypes'
import { definitionOf, nodeSignature, outputTypeOf } from '../NodeCatalog'
import { createInputs, type InputSource, type NodeInputs } from './NodeInputs'
import { isSplitOutput, type NodeOutput, type ShaderOps } from './ShaderOperations'

/** 判断输入源是已构建的 `GraphIndex` 还是原始 `Graph`。 */
function isGraphIndex(source: Graph | GraphIndex): source is GraphIndex {
  return 'incoming' in source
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
): CompileSession<T> {
  const { nodes, incoming } = isGraphIndex(source) ? source : indexGraph(source)
  const outputs = new Map<string, NodeOutput<T>>()
  const active = new Set<string>()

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
    const out = compiler({ node, signature, uv, time: seconds, ops, inputs })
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
): T {
  return createCompileSession(source, ops, uv, seconds).evalOutput(targetId, targetOutput)
}
