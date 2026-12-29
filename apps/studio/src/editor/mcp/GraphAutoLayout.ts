/**
 * 节点图自动分层排版引擎（Layered DAG Auto-Layout）。
 *
 * 结合最长路径分层、输出锚点右对齐、重心法连线交叉最小化以及实际节点卡片尺寸（含上方缩略图预览框），
 * 为 AI 批量构图或手动整理画布产出紧凑、清晰、零重叠的坐标布局。
 */

import { cardHeightFromCounts, DEFAULT_LAYOUT_METRICS } from '@starry/node-canvas'
import { wgslNodeInputRowCount, wgslNodeWidth } from '../../adapters/wgslCanvasAdapter'
import {
  isInputAnchorKind,
  isOutputAnchorKind,
  isPreviewEnabled,
  outputsOf,
  type GNode,
  type Graph,
} from '../../graph'

/** 自动排版配置项。 */
export interface AutoLayoutOptions {
  /** 相邻列之间的水平留白像素（默认 108）。 */
  readonly horizontalGap?: number | undefined
  /** 同列相邻节点之间的垂直留白像素（默认 42）。 */
  readonly verticalGap?: number | undefined
  /** 排版起点 X 坐标（默认 80）。 */
  readonly startX?: number | undefined
  /** 排版基线中心 Y 坐标（默认 220）。 */
  readonly centerY?: number | undefined
}

/** 自动排版计算结果。 */
export interface AutoLayoutResult {
  readonly positions: ReadonlyMap<string, { readonly x: number; readonly y: number }>
  readonly bounds: {
    readonly minX: number
    readonly minY: number
    readonly maxX: number
    readonly maxY: number
  }
}

interface LayoutBox {
  readonly id: string
  readonly width: number
  readonly cardHeight: number
  /** 卡片顶部额外向上延伸的缩略图预览高度（未开启缩略图时为 0）。 */
  readonly topExtension: number
}

function measureNodeBox(node: GNode, connectedInputs?: ReadonlySet<string>): LayoutBox {
  const width = wgslNodeWidth(node.kind)
  const outCount = outputsOf(node).length
  const inCount = wgslNodeInputRowCount(node, connectedInputs)
  const cardHeight = cardHeightFromCounts(outCount, inCount, DEFAULT_LAYOUT_METRICS)
  const topExtension = isPreviewEnabled(node)
    ? DEFAULT_LAYOUT_METRICS.previewSize + DEFAULT_LAYOUT_METRICS.previewGap
    : 0
  return { id: node.id, width, cardHeight, topExtension }
}

/** 计算整张节点图的分层无重叠排版坐标（纯函数，不修改输入图）。 */
export function computeGraphAutoLayout(graph: Graph, options: AutoLayoutOptions = {}): AutoLayoutResult {
  const horizontalGap = options.horizontalGap ?? 108
  const verticalGap = options.verticalGap ?? 42
  const startX = options.startX ?? 80
  const centerY = options.centerY ?? 220

  const positions = new Map<string, { readonly x: number; readonly y: number }>()
  if (graph.nodes.length === 0) {
    return {
      positions,
      bounds: { minX: startX, minY: centerY, maxX: startX, maxY: centerY },
    }
  }

  const nodeById = new Map<string, GNode>()
  const boxById = new Map<string, LayoutBox>()
  const parents = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  const indegree = new Map<string, number>()

  const connectedByNode = new Map<string, Set<string>>()
  for (const edge of graph.edges) {
    let set = connectedByNode.get(edge.to)
    if (!set) {
      set = new Set()
      connectedByNode.set(edge.to, set)
    }
    set.add(edge.input)
  }

  for (const node of graph.nodes) {
    nodeById.set(node.id, node)
    boxById.set(node.id, measureNodeBox(node, connectedByNode.get(node.id)))
    parents.set(node.id, [])
    children.set(node.id, [])
    indegree.set(node.id, 0)
  }

  for (const edge of graph.edges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to) || edge.from === edge.to) continue
    parents.get(edge.to)!.push(edge.from)
    children.get(edge.from)!.push(edge.to)
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  }

  // 1. Kahn 拓扑排序 + 最长路径深度分配层级
  const queue: string[] = []
  const layerOf = new Map<string, number>()
  for (const node of graph.nodes) {
    if ((indegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id)
      layerOf.set(node.id, 0)
    }
  }

  const topo: string[] = []
  let head = 0
  while (head < queue.length) {
    const id = queue[head++]!
    topo.push(id)
    const curLayer = layerOf.get(id) ?? 0
    for (const next of children.get(id) ?? []) {
      const prev = layerOf.get(next) ?? 0
      if (curLayer + 1 > prev) layerOf.set(next, curLayer + 1)
      const deg = (indegree.get(next) ?? 1) - 1
      indegree.set(next, deg)
      if (deg === 0) queue.push(next)
    }
  }

  // 兜底处理潜在环或孤立节点
  for (const node of graph.nodes) {
    if (!layerOf.has(node.id)) {
      layerOf.set(node.id, 0)
      topo.push(node.id)
    }
  }

  // 2. 将无入边但非输入锚点的节点尽量向右贴近其首个下游消费者，减少超长跨列连线
  for (let i = topo.length - 1; i >= 0; i--) {
    const id = topo[i]!
    const node = nodeById.get(id)!
    const kids = children.get(id) ?? []
    const pars = parents.get(id) ?? []
    if (pars.length === 0 && kids.length > 0 && !isInputAnchorKind(node.kind)) {
      const minChildLayer = Math.min(...kids.map(k => layerOf.get(k) ?? 0))
      if (minChildLayer > 0) {
        layerOf.set(id, minChildLayer - 1)
      }
    }
  }

  // 3. 将所有管线输出锚点统一对齐至最右列
  let maxLayer = 0
  for (const l of layerOf.values()) {
    if (l > maxLayer) maxLayer = l
  }
  const hasNonOutputAtMax = graph.nodes.some(
    n => !isOutputAnchorKind(n.kind) && (layerOf.get(n.id) ?? 0) === maxLayer,
  )
  const outputLayer = hasNonOutputAtMax && graph.nodes.some(n => isOutputAnchorKind(n.kind)) ? maxLayer + 1 : maxLayer
  for (const node of graph.nodes) {
    if (isOutputAnchorKind(node.kind)) {
      layerOf.set(node.id, outputLayer)
    }
  }

  // 4. 分组收集每层节点，并按原 Y 坐标与创建顺序给出稳定初始序
  const layerMap = new Map<number, string[]>()
  for (const node of graph.nodes) {
    const layer = layerOf.get(node.id) ?? 0
    let list = layerMap.get(layer)
    if (!list) {
      list = []
      layerMap.set(layer, list)
    }
    list.push(node.id)
  }

  const sortedLayers = [...layerMap.keys()].sort((a, b) => a - b)
  const originalIndex = new Map(graph.nodes.map((n, idx) => [n.id, idx]))
  for (const l of sortedLayers) {
    layerMap.get(l)!.sort((a, b) => {
      const na = nodeById.get(a)!
      const nb = nodeById.get(b)!
      if (na.y !== nb.y) return na.y - nb.y
      return (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0)
    })
  }

  // 5. 四轮往返重心排序（Barycenter Heuristic）降低连线交叉
  const orderIndex = new Map<string, number>()
  const refreshOrder = () => {
    for (const l of sortedLayers) {
      const list = layerMap.get(l)!
      list.forEach((id, idx) => orderIndex.set(id, idx))
    }
  }
  refreshOrder()

  const sortLayerByNeighbors = (layer: number, getNeighbors: (id: string) => readonly string[]) => {
    const list = layerMap.get(layer)!
    if (list.length <= 1) return
    const weights = new Map<string, number>()
    for (const id of list) {
      const neighbors = getNeighbors(id)
      if (neighbors.length === 0) {
        weights.set(id, orderIndex.get(id) ?? 0)
      } else {
        let sum = 0
        for (const nId of neighbors) sum += orderIndex.get(nId) ?? 0
        weights.set(id, sum / neighbors.length)
      }
    }
    list.sort((a, b) => {
      const diff = (weights.get(a) ?? 0) - (weights.get(b) ?? 0)
      if (Math.abs(diff) > 1e-4) return diff
      return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)
    })
    list.forEach((id, idx) => orderIndex.set(id, idx))
  }

  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < sortedLayers.length; i++) {
      sortLayerByNeighbors(sortedLayers[i]!, id => parents.get(id) ?? [])
    }
    for (let i = sortedLayers.length - 2; i >= 0; i--) {
      sortLayerByNeighbors(sortedLayers[i]!, id => children.get(id) ?? [])
    }
  }

  // 6. 按每列最大卡片宽度与节点总高度（含上方缩略图）精确排布坐标
  let cursorX = startX
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const l of sortedLayers) {
    const list = layerMap.get(l)!
    const colWidth = Math.max(...list.map(id => boxById.get(id)!.width))
    const totalHeight =
      list.reduce((acc, id) => {
        const box = boxById.get(id)!
        return acc + box.topExtension + box.cardHeight
      }, 0) +
      Math.max(0, list.length - 1) * verticalGap

    let cursorY = Math.round(centerY - totalHeight / 2)
    for (const id of list) {
      const box = boxById.get(id)!
      const nodeX = Math.round(cursorX)
      const nodeY = Math.round(cursorY + box.topExtension)
      positions.set(id, { x: nodeX, y: nodeY })

      minX = Math.min(minX, nodeX)
      minY = Math.min(minY, nodeY - box.topExtension)
      maxX = Math.max(maxX, nodeX + box.width)
      maxY = Math.max(maxY, nodeY + box.cardHeight)

      cursorY = nodeY + box.cardHeight + verticalGap
    }
    cursorX += colWidth + horizontalGap
  }

  return {
    positions,
    bounds: {
      minX: Number.isFinite(minX) ? minX : startX,
      minY: Number.isFinite(minY) ? minY : centerY,
      maxX: Number.isFinite(maxX) ? maxX : startX,
      maxY: Number.isFinite(maxY) ? maxY : centerY,
    },
  }
}
