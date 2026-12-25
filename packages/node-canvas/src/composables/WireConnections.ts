/**
 * 通用画布连线索引、端口相等性判定与 SVG 路径/渐变描述构建器。
 */

import type { CanvasAdapter, NodeRenderMeta } from '../adapter/CanvasAdapter'
import type { BaseGraphEdge, BaseGraphNode, PortRef } from '../core/GraphModel'
import { boundsIntersect, wireBounds, wirePath, type Point, type WorldBounds } from '../core/WirePath'

/** 单个已连接输入端口的上游来源记录。 */
export interface InputSourceRef<TNode extends BaseGraphNode = BaseGraphNode> {
  readonly node: TNode
  readonly output: string | undefined
}

/** 画布连接双向查找索引。 */
export interface CanvasConnections<TNode extends BaseGraphNode = BaseGraphNode> {
  readonly inputs: Map<string, Map<string, InputSourceRef<TNode>>>
  readonly outputs: Map<string, Set<string | undefined>>
}

/** 单条连线的起止颜色与是否跨类型渐变。 */
export interface WireColorPair {
  readonly start: string
  readonly end: string
  readonly mixed: boolean
}

/** 单条渲染用连线的完整 SVG 几何与着色信息。 */
export interface CanvasWire<TEdge extends BaseGraphEdge = BaseGraphEdge> {
  readonly edge: TEdge
  readonly sourceType: string
  readonly targetType: string
  readonly colors: WireColorPair
  readonly gradientId: string | undefined
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly d: string
  readonly stroke: string
}

/** 构建双向连接索引（输入至多连接一个来源，输出可扇出至多个节点，两侧均保留输出通道键）。 */
export function indexConnections<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  edges: readonly TEdge[],
  nodes: ReadonlyMap<string, TNode>,
): CanvasConnections<TNode> {
  const inputs = new Map<string, Map<string, InputSourceRef<TNode>>>()
  const outputs = new Map<string, Set<string | undefined>>()
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!
    const node = nodes.get(edge.from)
    if (!node) continue
    let sources = inputs.get(edge.to)
    if (!sources) {
      sources = new Map()
      inputs.set(edge.to, sources)
    }
    sources.set(edge.input, { node, output: edge.output })

    let sockets = outputs.get(edge.from)
    if (!sockets) {
      sockets = new Set()
      outputs.set(edge.from, sockets)
    }
    sockets.add(edge.output)
  }
  return { inputs, outputs }
}

/** 判断两个端口寻址对象是否指向同一端口。 */
export function samePort(a: PortRef | undefined, b: PortRef): boolean {
  return a?.id === b.id && a.input === b.input && a.output === b.output
}

/** 判断两条连线是否具有完全相同的起止端口。 */
export function sameEdge(a: BaseGraphEdge | undefined, b: BaseGraphEdge): boolean {
  return a?.from === b.from && a.output === b.output && a.to === b.to && a.input === b.input
}

/** 判断指定端口是否为某条连线的起点或终点。 */
export function touches(port: PortRef | undefined, edge: BaseGraphEdge | undefined): boolean {
  if (!port || !edge) return false
  return port.input === undefined
    ? port.id === edge.from && port.output === edge.output
    : port.id === edge.to && port.input === edge.input
}

/** 根据已解析的节点渲染元数据、端口颜色适配器与实时锚点生成所有可见连线的 SVG 路径和渐变定义（支持按视口包围盒裁剪）。 */
export function describeWires<TNode extends BaseGraphNode, TEdge extends BaseGraphEdge>(
  edges: readonly TEdge[],
  metaById: ReadonlyMap<string, NodeRenderMeta>,
  adapter: Pick<CanvasAdapter<TNode>, 'resolvePortStyle'>,
  anchor: (port: PortRef) => Point,
  gradientPrefix: string,
  cullBounds?: WorldBounds | undefined,
  pinnedEdge?: BaseGraphEdge | undefined,
): CanvasWire<TEdge>[] {
  const wires: CanvasWire<TEdge>[] = []
  for (let index = 0; index < edges.length; index++) {
    const edge = edges[index]!
    const srcMeta = metaById.get(edge.from)
    const dstMeta = metaById.get(edge.to)
    const sourceType = srcMeta?.outputs.find(p => p.key === edge.output)?.typeId
    const targetType = dstMeta?.inputs.find(p => p.key === edge.input)?.typeId
    if (!sourceType || !targetType) continue

    const start = anchor({ id: edge.from, output: edge.output })
    const end = anchor({ id: edge.to, input: edge.input })
    if (cullBounds && !sameEdge(pinnedEdge, edge) && !boundsIntersect(wireBounds(start, end), cullBounds)) {
      continue
    }
    const startColor = adapter.resolvePortStyle(sourceType).color
    const endColor = adapter.resolvePortStyle(targetType).color
    const mixed = sourceType !== targetType && startColor !== endColor
    const colors: WireColorPair = { start: startColor, end: endColor, mixed }
    const gradientId = mixed ? `${gradientPrefix}-${index}` : undefined
    const coincident = start.x === end.x && start.y === end.y

    wires.push({
      edge,
      sourceType,
      targetType,
      colors,
      gradientId,
      x1: start.x + (coincident ? 1 : 0),
      y1: start.y,
      x2: end.x - (coincident ? 1 : 0),
      y2: end.y,
      d: wirePath(start, end),
      stroke: gradientId ? `url(#${gradientId})` : startColor,
    })
  }
  return wires
}
