/**
 * WGSL 节点图邻接索引与拓扑依赖分析桥接层。
 * 底层纯图算法全部委托通用子包 `@starry/node-canvas/core`，本模块仅注入 WGSL 类型校验与时间节点谓词。
 */

import {
  collectAffectedDescendants,
  collectAncestors,
  computeSubgraphKey,
  hasMatchingAncestor,
  indexGraphAdjacency,
  type GraphAdjacencyIndex,
} from '@starry/node-canvas/core'
import { resolveGraph } from './GraphInference'
import type { Edge, GNode, Graph } from './GraphTypes'
import { definitionOf, isKind, nodeSignature, outputTypeOf, portAcceptsType } from './NodeCatalog'

/** 节点图双向邻接索引结构，供编译器与 GPU 脏区扩散调度器共享。 */
export type GraphIndex = GraphAdjacencyIndex<GNode, Edge>

/** 为已推断具体签名的图建立快速前向与反向有效连线索引（自动跳过类型不合法的边）。 */
export function indexResolvedGraph(graph: Graph): GraphIndex {
  return indexGraphAdjacency(graph, (edge, nodes) => {
    const target = nodes.get(edge.to)
    if (!target || !isKind(target.kind)) return false
    return portAcceptsType(target, edge.input, outputTypeOf(nodes.get(edge.from), edge.output))
  })
}

/** 编译与播放共用同一份有效连线规则；遇到临时不完整图时跳过失效端口。 */
export function indexGraph(graph: Graph): GraphIndex {
  return indexResolvedGraph(resolveGraph(graph) ?? graph)
}

/** 收集目标节点的所有上游祖先节点标识（不含目标自身，按字典序稳定返回）。 */
export function ancestors(index: GraphIndex, targetId: string): string[] {
  return collectAncestors(index, targetId)
}

/**
 * 计算目标节点及其全部祖先子图的稳定结构缓存键。
 * 包含子图内各节点的 `kind`、解析后的 `signature` 与连线拓扑；本地参数值经共享 uniform 动态更新，不进入缓存键。
 */
export function subgraphKey(index: GraphIndex, targetId: string): string {
  return computeSubgraphKey(index, targetId, node => nodeSignature(node).id)
}

/** 收集指定起始节点集合所影响到的所有节点标识（包含自身及全部传递下游节点）。 */
export function affectedDescendants(index: GraphIndex, roots: Iterable<string>): Set<string> {
  return collectAffectedDescendants(index, roots)
}

/** 基于已有邻接索引判断目标节点的上游子图是否依赖时间动画节点。 */
export function usesTimeFromIndex(index: GraphIndex, targetId: string): boolean {
  return hasMatchingAncestor(index, targetId, node => Boolean(definitionOf(node.kind).animated))
}

/** 仅跟踪目标节点可达的时间上游，避免无关时钟节点触发静态预览重绘。 */
export function usesTime(graph: Graph, targetId: string): boolean {
  return usesTimeFromIndex(indexGraph(graph), targetId)
}
