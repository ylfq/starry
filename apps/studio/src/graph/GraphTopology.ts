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
import {
  aggregateFullStructuralStamp,
  aggregateIdFromKind,
  aggregateInterfaceStamp,
  getActiveAggregateInterface,
  getAggregateDef,
  isAggregateInputKind,
  isAggregateKind,
  isAggregateOutputKind,
} from './AggregateNodes'
import { resolveGraph } from './GraphInference'
import type { Edge, GNode, Graph } from './GraphTypes'
import { isAnimatedBuiltinUniformId } from './MaterialDefs'
import {
  definitionOf,
  isKind,
  isMaterialShaderKind,
  nodeSignature,
  outputTypeOf,
  portAcceptsType,
} from './NodeCatalog'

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

/** 计算单个节点的编译结构指纹（包含解析后的 `signatureId`、`compileTime` 配置值、`compileOnNonZero` 非零门控位及聚合节点接口/子图指纹）。 */
export function nodeStructuralStamp(node: GNode): string {
  const sig = nodeSignature(node)
  let stamp = sig.id
  if (isAggregateOutputKind(node.kind)) {
    const active = getActiveAggregateInterface()
    if (active) stamp += `|aggIface=${aggregateInterfaceStamp(active)}`
  } else if (isAggregateInputKind(node.kind)) {
    const active = getActiveAggregateInterface()
    const portKey = typeof node.params.portKey === 'string' ? node.params.portKey : ''
    const port = active?.inputs.find(p => p.key === portKey)
    stamp += `|aggInSrc=${port?.previewSource ?? 'default'}`
  } else if (isAggregateKind(node.kind)) {
    const def = getAggregateDef(aggregateIdFromKind(node.kind))
    if (def) stamp += `|${aggregateFullStructuralStamp(def)}`
  }
  for (const param of sig.params) {
    if (param.compileTime) {
      const val = node.params[param.key] ?? sig.defaults[param.key]
      stamp += `|${param.key}=${String(val)}`
    } else if (param.type === 'range' && param.compileOnNonZero) {
      const val = Number(node.params[param.key] ?? sig.defaults[param.key] ?? 0)
      stamp += `|${param.key}>0:${val > 0 ? 1 : 0}`
    }
  }
  return stamp
}

/**
 * 计算目标节点及其全部祖先子图的稳定结构缓存键。
 * 包含子图内各节点的 `kind`、解析后的 `signature`、编译期开关参数与连线拓扑；数值参数经共享 uniform 动态更新，不进入缓存键。
 */
export function subgraphKey(index: GraphIndex, targetId: string): string {
  return computeSubgraphKey(index, targetId, nodeStructuralStamp)
}

/** 收集指定起始节点集合所影响到的所有节点标识（包含自身及全部传递下游节点）。 */
export function affectedDescendants(index: GraphIndex, roots: Iterable<string>): Set<string> {
  return collectAffectedDescendants(index, roots)
}

/** 基于已有邻接索引判断目标节点的上游子图是否依赖时间动画节点（含绑定了内置时钟 Uniform 的 `uniform` 节点与绑定了预览模拟时钟的 `aggregateInput` 节点）。 */
export function usesTimeFromIndex(index: GraphIndex, targetId: string): boolean {
  const activeAgg = getActiveAggregateInterface()
  return hasMatchingAncestor(
    index,
    targetId,
    node =>
      Boolean(definitionOf(node.kind).animated) ||
      (node.kind === 'uniform' && isAnimatedBuiltinUniformId(String(node.params.refId ?? ''))) ||
      (node.kind === 'aggregateInput' &&
        activeAgg?.inputs.find(p => p.key === String(node.params.portKey ?? ''))?.previewSource === 'time'),
  )
}

/** 仅跟踪目标节点可达的时间上游，避免无关时钟节点触发静态预览重绘。 */
export function usesTime(graph: Graph, targetId: string): boolean {
  return usesTimeFromIndex(indexGraph(graph), targetId)
}

/** 节点卡片缩略图几何投影形状。 */
export type ThumbShape = 'plane' | 'sphere'

/** 判断目标节点的上游子图是否包含材质着色节点（用于识别材质混合下游节点）。 */
export function hasMaterialShaderAncestor(index: GraphIndex, targetId: string): boolean {
  return hasMatchingAncestor(index, targetId, node => isMaterialShaderKind(node.kind))
}

/** 计算节点在未手动覆写 `previewShape` 时的自动默认缩略图形状（材质及材质混合下游走球面，常规节点走平面）。 */
export function defaultThumbShapeFromIndex(index: GraphIndex, nodeId: string): ThumbShape {
  const node = index.nodes.get(nodeId)
  if (!node) return 'plane'
  if (isMaterialShaderKind(node.kind)) return 'sphere'
  if (outputTypeOf(node) === 'color' && hasMaterialShaderAncestor(index, nodeId)) {
    return 'sphere'
  }
  return 'plane'
}

/** 解析节点最终生效的卡片缩略图几何形状（优先采用用户手动切换的 `previewShape`，否则回退至自动语义区分）。 */
export function resolveThumbShapeFromIndex(index: GraphIndex, nodeId: string): ThumbShape {
  const node = index.nodes.get(nodeId)
  if (!node) return 'plane'
  if (node.previewShape === 'plane' || node.previewShape === 'sphere') {
    return node.previewShape
  }
  return defaultThumbShapeFromIndex(index, nodeId)
}
