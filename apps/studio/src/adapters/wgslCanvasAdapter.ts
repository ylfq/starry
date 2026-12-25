/**
 * WGSL 节点画布渲染适配器。
 * 将繁星（Starry）的 19 种 WGSL 端口视觉样式、节点布局宽度规则、按需物理层端口折叠、泛型签名约束悬浮提示
 * 以及节点库拖放载荷解析注入通用画布包 `@starry/node-canvas`。
 */

import {
  DEFAULT_LAYOUT_METRICS,
  KNOT_DIAMETER,
  cardHeightFromCounts,
  type CanvasAdapter,
  type CanvasDragDropAdapter,
  type NodeRenderMeta,
  type PortVisualStyle,
  type RenderInputPort,
} from '@starry/node-canvas'
import type { TypeExpr } from '@starry/type-solver'
import {
  definitionOf,
  getActiveAggregateInterface,
  getAggregateRegistryVersion,
  inputsOf,
  isAggregateInputKind,
  isAggregateKind,
  isAggregateOutputKind,
  isOutputKind,
  isMaterialShaderKind,
  isPreviewEnabled,
  isVertexOutputKind,
  isWideCardKind,
  nodeLabel,
  nodeSignature,
  nodeStructuralStamp,
  nodeSubtitle,
  outputsOf,
  portTypeExprOf,
  visiblePhysicalInputKeys,
  type GNode,
  type Kind,
  type PortType,
} from '../graph'
import { draggedNode, endNodeDrag, hasDraggedNode, readDraggedNode } from './NodeDragTransfer'
import { resolveInputPortDescription, resolveOutputPortDescription } from './PortDescriptions'
import { portTypes } from './PortTypes'
import { wgslSolver } from './wgslTypeDomain'

/** 预构建并冻结的 19 种 WGSL 端口样式表，保证画布渲染热路径 O(1) 零分配查询。 */
const FROZEN_PORT_STYLES: Readonly<Record<string, PortVisualStyle>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(portTypes) as PortType[]).map(type => {
      const s = portTypes[type]
      return [
        type,
        Object.freeze<PortVisualStyle>({
          color: s.color,
          name: s.name,
          badge: s.short,
          codeLabel: s.shader,
        }),
      ]
    }),
  ),
)

const FALLBACK_PORT_STYLE: PortVisualStyle = Object.freeze({
  color: '#a5c4df',
  name: '未知类型',
  badge: 'any',
  codeLabel: 'any',
})

/** 按 WGSL 业务节点分组与类型决定节点卡片宽度（px）。 */
export function wgslNodeWidth(kind: Kind): number {
  if (kind === 'reroute') return KNOT_DIAMETER
  if (isAggregateKind(kind) || isAggregateOutputKind(kind)) return 216
  if (isOutputKind(kind) || isVertexOutputKind(kind) || isMaterialShaderKind(kind)) return 224
  return isWideCardKind(kind) ? 212 : 200
}

/** 判断泛型类型表达式是否包含变量、联合或可变元组（需要展示额外约束说明）。 */
function isNonConcreteTypeExpr(expr: TypeExpr | undefined): boolean {
  if (!expr) return false
  switch (expr.kind) {
    case 'union':
    case 'tuple':
      return true
    case 'product':
      return expr.ctor === 'gen' || expr.axes.some(a => a.kind !== 'axisConst')
    default:
      return false
  }
}

/** 按结构指纹与激活端口列表缓存不变的 `NodeRenderMeta`，避免每帧重复构造端口数组。 */
const renderMetaCache = new Map<string, NodeRenderMeta>()

/**
 * 解析并缓存单个节点在画布上的完整渲染元数据：
 * - 对 `physicalMaterial` 按已启用的物理扩展层及当前连线状态动态折叠未启用端口；
 * - 对 `uniform` / `attribute` / `aggregateInput` 注入无端口（`portless`）内联选择器行，便于在卡片内直接切换引用目标。
 */
function resolveWgslNodeMetaWithEdges(
  node: GNode,
  connectedInputs?: ReadonlySet<string>,
  resolveMaterialDefName?: (kind: 'uniform' | 'attribute', refId: string) => string | undefined,
): NodeRenderMeta {
  const sig = nodeSignature(node)
  const previewEnabled = isPreviewEnabled(node)
  const isNoPreviewKind =
    node.kind === 'reroute' ||
    isOutputKind(node.kind) ||
    isVertexOutputKind(node.kind) ||
    isAggregateOutputKind(node.kind)
  const visibleKeys =
    node.kind === 'physicalMaterial' ? visiblePhysicalInputKeys(node, connectedInputs) : null
  const visTag = visibleKeys ? [...visibleKeys].join(',') : ''
  const boundName =
    (node.kind === 'uniform' || node.kind === 'attribute') && typeof node.params.refId === 'string' && node.params.refId
      ? (resolveMaterialDefName?.(node.kind, node.params.refId) ?? '')
      : isAggregateInputKind(node.kind) && typeof node.params.portKey === 'string' && node.params.portKey
        ? (getActiveAggregateInterface()?.inputs.find(p => p.key === node.params.portKey)?.label ?? '')
        : ''
  const aggVer =
    isAggregateKind(node.kind) || isAggregateOutputKind(node.kind) || isAggregateInputKind(node.kind)
      ? `|v${getAggregateRegistryVersion()}`
      : ''
  const cacheKey = `${node.kind}|${nodeStructuralStamp(node)}|${previewEnabled ? 1 : 0}|${visTag}|${boundName}${aggVer}`
  const cached = renderMetaCache.get(cacheKey)
  if (cached) return cached

  const def = definitionOf(node.kind)
  const paramByKey = new Map(sig.params.map(p => [p.key, p]))
  const paramKeys = new Set(sig.params.filter(p => p.port !== false).map(p => p.key))
  const filteredInputs = visibleKeys ? sig.inputs.filter(p => visibleKeys.has(p.key)) : sig.inputs
  const subtitle = nodeSubtitle(node, boundName)

  const mappedInputs: RenderInputPort[] = filteredInputs.map(p => ({
    key: p.key,
    label: p.label,
    typeId: p.type,
    description: resolveInputPortDescription(node, p, paramByKey.get(p.key), boundName),
    hasParam: paramKeys.has(p.key),
  }))
  if (node.kind === 'uniform' || node.kind === 'attribute') {
    const refPort = {
      key: 'refId',
      label: node.kind === 'uniform' ? 'Uniform' : 'Attribute',
      type: sig.output ?? ('scalar' as const),
    }
    mappedInputs.push({
      key: 'refId',
      label: refPort.label,
      typeId: refPort.type,
      description: resolveInputPortDescription(node, refPort, paramByKey.get('refId'), boundName),
      hasParam: true,
      portless: true,
    })
  } else if (isAggregateInputKind(node.kind)) {
    const refPort = {
      key: 'portKey',
      label: '输入端口',
      type: sig.output ?? ('scalar' as const),
    }
    mappedInputs.push({
      key: 'portKey',
      label: refPort.label,
      typeId: refPort.type,
      description: resolveInputPortDescription(node, refPort, paramByKey.get('portKey'), boundName),
      hasParam: true,
      portless: true,
    })
  }

  const isKnot = node.kind === 'reroute'
  const knotPortType = sig.output ?? sig.inputs[0]?.type ?? 'scalar'
  const knotAccent = (FROZEN_PORT_STYLES[knotPortType] ?? FALLBACK_PORT_STYLE).color

  const meta: NodeRenderMeta = Object.freeze({
    ...(isKnot ? { shape: 'knot' as const } : {}),
    title: nodeLabel(node),
    subtitle,
    accentColor: isKnot ? knotAccent : def.color,
    icon: def.icon ?? node.kind,
    width: wgslNodeWidth(node.kind),
    inputs: mappedInputs,
    outputs: sig.outputs.map(p => ({
      ...(p.key !== undefined ? { key: p.key } : {}),
      label: p.label,
      typeId: p.type,
      description: resolveOutputPortDescription(node, p, boundName),
    })),
    previewEnabled: isNoPreviewKind ? false : previewEnabled,
    showPreviewToggle: !isNoPreviewKind,
  })
  if (renderMetaCache.size > 512) renderMetaCache.clear()
  renderMetaCache.set(cacheKey, meta)
  return meta
}

/** 节点库外部拖放到画布的载荷适配器。 */
const wgslDragDropAdapter: CanvasDragDropAdapter = {
  hasPayload: event => hasDraggedNode(event),
  peekPreview: () => {
    const dragged = draggedNode.value
    if (!dragged) return null
    const def = definitionOf(dragged.kind)
    const inputCount =
      dragged.kind === 'physicalMaterial'
        ? visiblePhysicalInputKeys({ params: def.defaults }).size
        : dragged.kind === 'uniform' || dragged.kind === 'attribute' || isAggregateInputKind(dragged.kind)
          ? 1
          : inputsOf(dragged).length
    return {
      kind: dragged.kind,
      icon: def.icon ?? dragged.kind,
      label: nodeLabel(dragged),
      color: def.color,
      width: wgslNodeWidth(dragged.kind),
      height: cardHeightFromCounts(outputsOf(dragged).length, inputCount, DEFAULT_LAYOUT_METRICS),
    }
  },
  readDrop: event => {
    const dragged = readDraggedNode(event)
    if (!dragged) return null
    return { kind: dragged.kind, meta: dragged.signature }
  },
  clearDrag: () => endNodeDrag(),
}

/** 构造能感知当前节点已连接输入端口集合与材质级预定义名称的画布适配器实例。 */
export function createWgslCanvasAdapter(
  getConnectedInputs?: (nodeId: string) => ReadonlySet<string> | undefined,
  resolveMaterialDefName?: (kind: 'uniform' | 'attribute', refId: string) => string | undefined,
): CanvasAdapter<GNode> {
  return {
    resolveNodeMeta: node =>
      resolveWgslNodeMetaWithEdges(node, getConnectedInputs?.(node.id), resolveMaterialDefName),
    resolvePortStyle: typeId => FROZEN_PORT_STYLES[typeId] ?? FALLBACK_PORT_STYLE,
    resolvePortHint: (node, direction, portKey) => {
      const info = portTypeExprOf(node, direction, portKey)
      if (!info || !isNonConcreteTypeExpr(info.expr)) return null
      const detail = wgslSolver.describeTypeExpr(info.expr, info.clause)
      return `签名类型：${wgslSolver.formatTypeExpr(info.expr)}` + (detail ? `（${detail}）` : '')
    },
    dragDrop: wgslDragDropAdapter,
  }
}
