/**
 * 按需驱动的有向无环图（DAG）着色器表达式编译器。
 * 从目标输出节点逆向递归收集上游依赖并记忆化求值，带递归环路保护与多通道拆分提取。
 */

import { components } from '../../math'
import { indexGraph, type GraphIndex } from '../GraphTopology'
import type { Edge, Graph, PortType } from '../GraphTypes'
import { definitionOf, nodeSignature, outputTypeOf } from '../NodeCatalog'
import { createInputs, type InputSource } from './NodeInputs'
import { isSplitOutput, type NodeOutput, type ShaderOps } from './ShaderOperations'

/** 判断输入源是已构建的 `GraphIndex` 还是原始 `Graph`。 */
function isGraphIndex(source: Graph | GraphIndex): source is GraphIndex {
  return 'incoming' in source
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

  /** 递归记忆化编译单个节点，构造其强类型输入集合并调用签名或节点级编译器。 */
  function compile(id: string): NodeOutput<T> {
    const cached = outputs.get(id)
    if (cached !== undefined) return cached
    const node = nodes.get(id)
    if (!node) return ops.zero('color')
    active.add(id)
    const sources = new Map<string, InputSource<T>>()
    for (const [key, edge] of incoming.get(id) ?? []) {
      const emitted = outputTypeOf(nodes.get(edge.from), edge.output) ?? 'scalar'
      sources.set(key, { value: readEdge(edge, emitted), type: emitted })
    }
    const definition = definitionOf(node.kind)
    const signature = nodeSignature(node)
    const inputs = createInputs(node, signature, ops, sources)
    const compiler = signature.compile ?? definition.compile
    const out = compiler({ node, signature, uv, time: seconds, ops, inputs })
    active.delete(id)
    outputs.set(id, out)
    return out
  }

  const emitted = outputTypeOf(nodes.get(targetId), targetOutput) ?? 'scalar'
  return readOutput(compile(targetId), targetOutput, emitted)
}
