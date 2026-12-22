/**
 * 节点数值读数规划与标量格式化（纯逻辑层，不依赖 WebGPU/TSL）。
 * 分析节点图中每个节点的空间依赖、时间依赖，以及需要实时回读的标量节点和已连接参数上游端口，
 * 供 UI 组件直接导入格式化函数而不引入 GPU 运行时。
 */

import {
  AGGREGATE_INPUT_KIND,
  definitionOf,
  isAnimatedBuiltinUniformId,
  nodeSignature,
  outputTypeOf,
  paramsOf,
  type AggregateNodeDef,
  type Graph,
  type GraphIndex,
} from '../../graph'
import { laneCount, type MathType, type ScalarType } from '../../math'

/** 单个节点的求值特征分析结果。 */
export interface NodeEvalInfo {
  /** 输出是否依赖采样坐标（UV）而逐像素变化。 */
  spatial: boolean
  /** 输出是否依赖全局动画时钟 `seconds`。 */
  animated: boolean
  /** 若该节点满足标量读数条件，记录其标量类型，否则为 `null`。 */
  readoutType: ScalarType | null
}

/** 单个上游输出端口经 GPU 计算回读得到的实时数值。 */
export interface PortReadout {
  type: MathType
  lanes: number[]
}

/** 读数缓冲区中的单个打包条目。 */
export interface ReadoutItem {
  key: string
  nodeId: string
  output: string | undefined
  type: MathType
  /** 在共享 `u32` 存储缓冲区中的起始字偏移。 */
  offset: number
  /** 占用的 32 位字数量（等于类型分量数）。 */
  words: number
  /** 是否同时作为节点卡片顶部显示的标量读数。 */
  forNodeReadout: boolean
}

/** 整张图的读数分析与内存布局计划。 */
export interface GraphReadoutPlan {
  nodes: Map<string, NodeEvalInfo>
  spatialNodes: Set<string>
  readoutNodeIds: Set<string>
  items: ReadoutItem[]
  totalWords: number
  hasAnimatedReadout: boolean
}

/** 生成读数条目的唯一端口键（省略 `output` 表示主输出）。 */
export function readoutPortKey(nodeId: string, output?: string): string {
  return output === undefined ? nodeId : `${nodeId}:${output}`
}

/** 将浮点标量格式化为紧凑易读字符串（极大值转科学计数法，近零值规整为 `0.00`）。 */
export function formatScalarReadout(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const size = Math.abs(value)
  if (size >= 1e6) return value.toExponential(2)
  const normalized = size < 0.005 ? 0 : value
  return normalized.toFixed(2)
}

/** 按指定标量类型格式化回读数值（布尔、整数或浮点）。 */
export function formatTypedScalar(value: number, type: ScalarType): string {
  if (type === 'bool') return String(value !== 0)
  if (type === 'int' || type === 'uint') return String(Math.trunc(value))
  return formatScalarReadout(value)
}

/** 构造一份空读数计划，用于初始状态。 */
export function emptyReadoutPlan(): GraphReadoutPlan {
  return {
    nodes: new Map(),
    spatialNodes: new Set(),
    readoutNodeIds: new Set(),
    items: [],
    totalWords: 0,
    hasAnimatedReadout: false,
  }
}

/** 分析每个节点的空间依赖、时间依赖，以及标量读数与已连接属性实时读数的打包布局（原生感知聚合输入端口预览模拟源）。 */
export function planGraphReadouts(
  graph: Graph,
  index: GraphIndex,
  activeAggregate?: AggregateNodeDef | null,
): GraphReadoutPlan {
  const infoMap = new Map<string, NodeEvalInfo>()
  const active = new Set<string>()
  const aggPortByKey = new Map((activeAggregate?.inputs ?? []).map(p => [p.key, p]))

  function evaluate(id: string): NodeEvalInfo {
    const cached = infoMap.get(id)
    if (cached) return cached
    const node = index.nodes.get(id)
    if (!node || active.has(id)) {
      return { spatial: false, animated: false, readoutType: null }
    }
    active.add(id)
    const inputs = index.incoming.get(id)
    const deps: NodeEvalInfo[] = []
    for (const edge of inputs?.values() ?? []) {
      deps.push(evaluate(edge.from))
    }
    active.delete(id)

    if (node.kind === AGGREGATE_INPUT_KIND) {
      const portKey = typeof node.params.portKey === 'string' ? node.params.portKey : ''
      const port = portKey ? aggPortByKey.get(portKey) : undefined
      const src = port?.previewSource ?? 'default'
      const spatial = src === 'uv' || src === 'position'
      const animated = src === 'time'
      const output = nodeSignature(node).output
      const scalarOutput =
        output === 'scalar' || output === 'int' || output === 'uint' || output === 'bool' ? output : null
      const info: NodeEvalInfo = {
        spatial,
        animated,
        readoutType: !spatial && scalarOutput ? scalarOutput : null,
      }
      infoMap.set(id, info)
      return info
    }

    const def = definitionOf(node.kind)
    const connectedInputs = new Set(inputs?.keys() ?? [])
    // 在纯运算聚合节点上下文中禁用未连线隐式 UV 空间回退，空间性仅沿聚合输入端口传播
    const localSpatial = activeAggregate
      ? false
      : typeof def.spatial === 'function'
        ? def.spatial(connectedInputs)
        : Boolean(def.spatial)
    const spatial = localSpatial || deps.some(d => d.spatial)
    const localAnimated =
      Boolean(def.animated) ||
      (node.kind === 'uniform' && isAnimatedBuiltinUniformId(String(node.params.refId ?? '')))
    const animated = localAnimated || deps.some(d => d.animated)

    const output = nodeSignature(node).output
    const scalarOutput =
      output === 'scalar' || output === 'int' || output === 'uint' || output === 'bool' ? output : null
    const readoutType = !spatial && scalarOutput && def.readout ? scalarOutput : null

    const info: NodeEvalInfo = { spatial, animated, readoutType }
    infoMap.set(id, info)
    return info
  }

  const spatialNodes = new Set<string>()
  const readoutNodeIds = new Set<string>()
  const itemMap = new Map<string, ReadoutItem>()
  let hasAnimatedReadout = false

  for (const node of graph.nodes) {
    const info = evaluate(node.id)
    if (info.spatial) spatialNodes.add(node.id)
    if (info.readoutType) {
      readoutNodeIds.add(node.id)
      const key = readoutPortKey(node.id)
      itemMap.set(key, {
        key,
        nodeId: node.id,
        output: undefined,
        type: info.readoutType,
        offset: 0,
        words: 1,
        forNodeReadout: true,
      })
      if (info.animated) hasAnimatedReadout = true
    }
  }

  // 为所有连接到非空间上游的参数端口收集实时值（按上游输出端口去重）
  for (const node of graph.nodes) {
    const incoming = index.incoming.get(node.id)
    if (!incoming || incoming.size === 0) continue
    for (const param of paramsOf(node)) {
      const edge = incoming.get(param.key)
      if (!edge) continue
      const sourceInfo = evaluate(edge.from)
      if (sourceInfo.spatial) continue
      const sourceType = outputTypeOf(index.nodes.get(edge.from), edge.output)
      if (!sourceType) continue
      const key = readoutPortKey(edge.from, edge.output)
      if (!itemMap.has(key)) {
        itemMap.set(key, {
          key,
          nodeId: edge.from,
          output: edge.output,
          type: sourceType,
          offset: 0,
          words: laneCount(sourceType),
          forNodeReadout: false,
        })
      }
      if (sourceInfo.animated) hasAnimatedReadout = true
    }
  }

  const items = [...itemMap.values()]
  let totalWords = 0
  for (const item of items) {
    item.offset = totalWords
    totalWords += item.words
  }

  return { nodes: infoMap, spatialNodes, readoutNodeIds, items, totalWords, hasAnimatedReadout }
}
