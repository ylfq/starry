/**
 * 繁星（Starry）节点目录、节点规格、已求解节点图、材质定义与自定义聚合节点的只读 MCP 序列化器。
 * 复用工作台既有单一事实源（`NodeCatalog`、`NodeTaxonomy`、`NodeSearchIndex`、`PortDescriptions`、`MaterialDefs`），
 * 刻意不包含任何案例库（Showcase）数据。
 */

import type {
  AggregateSummaryInfo,
  CatalogNodeSummary,
  GetGraphResult,
  GraphEdgeInfo,
  GraphNodeInfo,
  MaterialDefsResult,
  NodeParamSpecInfo,
  NodePortSpecInfo,
  NodeSpecResult,
} from '@starry/mcp-server/protocol'
import {
  resolveInputPortDescription,
  resolveOutputPortDescription,
} from '../../adapters/PortDescriptions'
import { wgslSolver } from '../../adapters/wgslTypeDomain'
import { ALL_BUILTIN_TEXTURE_ASSETS } from '../../gpu/types'
import {
  aggregateIdFromKind,
  aggregateKindOf,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  defaultTextureColorSpaceFor,
  definitionOf,
  formatSignature,
  inputsOf,
  isAggregateKind,
  isBuiltinAllowedInAggregate,
  isKind,
  isTextureUniformType,
  makeNode,
  NODE_CATEGORIES,
  nodeEn,
  nodeLabel,
  nodeSignature,
  nodeSubtitle,
  outputsOf,
  paramsOf,
  portTypeName,
  resolveGraphDetailed,
  signatureOf,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type NodeSignature,
  type Param,
  type PortType,
} from '../../graph'
import { typeName } from '../../math'
import { filterNodeCategoriesForMode } from '../library/NodeSearchIndex'

const DOMAIN_BY_KIND = new Map<string, string>()
const CATEGORY_NAME_BY_KIND = new Map<string, string>()
for (const cat of NODE_CATEGORIES) {
  for (const kind of cat.kinds) {
    DOMAIN_BY_KIND.set(kind, cat.domain)
    CATEGORY_NAME_BY_KIND.set(kind, cat.name)
  }
}

function serializePort(
  node: GNode,
  direction: 'in' | 'out',
  key: string,
  label: string,
  type: PortType,
  param: Param | undefined,
  boundName?: string,
): NodePortSpecInfo {
  const description =
    direction === 'in'
      ? resolveInputPortDescription(node, { key, label, type }, param, boundName)
      : resolveOutputPortDescription(node, { ...(key ? { key } : {}), label, type }, boundName)
  return {
    key,
    label,
    type,
    wgslType: portTypeName(type),
    ...(description ? { description } : {}),
  }
}

function serializeParamSpec(node: GNode, param: Param, defaultValue: unknown): NodeParamSpecInfo {
  const baseDesc = resolveInputPortDescription(
    node,
    { key: param.key, label: param.label, type: 'scalar' },
    param,
  )
  switch (param.type) {
    case 'range':
      return {
        key: param.key,
        label: param.label,
        type: 'range',
        valueType: param.valueType ?? 'scalar',
        min: param.min,
        max: param.max,
        step: param.step,
        defaultValue,
        description: baseDesc,
      }
    case 'tuple':
      return {
        key: param.key,
        label: param.label,
        type: 'tuple',
        valueType: param.valueType,
        defaultValue,
        description: baseDesc,
      }
    case 'enum':
      return {
        key: param.key,
        label: param.label,
        type: 'enum',
        options: param.options.map(o => ({ value: o.value, label: o.label })),
        defaultValue,
        description: baseDesc,
      }
    default:
      return {
        key: param.key,
        label: param.label,
        type: param.type,
        defaultValue,
        description: baseDesc,
      }
  }
}

/** 按关键词、领域、分类与模式检索可用节点目录。 */
export function serializeNodeCatalogSearch(options: {
  readonly query?: string | undefined
  readonly domain?: string | undefined
  readonly category?: string | undefined
  readonly mode: 'shader' | 'aggregate'
  readonly limit?: number | undefined
  readonly docAggregates: readonly AggregateNodeDef[]
  readonly libraryAggregates: readonly AggregateNodeDef[]
  readonly activeAggregateId: string | null
}): { readonly mode: 'shader' | 'aggregate'; readonly total: number; readonly nodes: readonly CatalogNodeSummary[] } {
  const categories = filterNodeCategoriesForMode(options.query ?? '', options.mode, {
    docAggregates: options.docAggregates,
    libraryAggregates: options.libraryAggregates,
    activeAggregateId: options.activeAggregateId,
  })

  const categoryFilter = options.category?.trim().toLowerCase() ?? ''
  const matched: CatalogNodeSummary[] = []

  for (const cat of categories) {
    if (options.domain && cat.domain !== options.domain) continue
    if (
      categoryFilter &&
      cat.id.toLowerCase() !== categoryFilter &&
      !cat.name.toLowerCase().includes(categoryFilter) &&
      !cat.shortName.toLowerCase().includes(categoryFilter)
    ) {
      continue
    }
    for (const kind of cat.kinds) {
      const def = definitionOf(kind)
      const isAgg = isAggregateKind(kind)
      const signatureSummary = def.isPolymorphic
        ? def.scheme.clauses.map(clause => wgslSolver.formatClause(clause)).join(' ; ')
        : formatSignature(def.defaultSignature)
      matched.push({
        kind,
        label: nodeLabel({ kind }),
        en: nodeEn({ kind }),
        subtitle: nodeSubtitle({ kind }),
        domain: cat.domain,
        category: cat.name,
        description: def.description ?? '',
        ...(def.formula ? { formula: def.formula } : {}),
        signatureSummary,
        isPolymorphic: def.isPolymorphic,
        allowedInAggregate: isAgg || isBuiltinAllowedInAggregate(kind),
        isAggregate: isAgg,
      })
    }
  }

  const maxItems = Math.max(1, Math.min(200, options.limit ?? 60))
  return {
    mode: options.mode,
    total: matched.length,
    nodes: matched.slice(0, maxItems),
  }
}

/** 查询单个节点 `kind`（支持内建与 `agg:<id>`）的完整端口、参数与重载签名技术规格。 */
export function serializeNodeSpec(kind: string, signatureId?: string): NodeSpecResult {
  if (!isKind(kind)) {
    throw new Error(`未知节点类型「${kind}」，请先调用 search_nodes 查询有效 kind。`)
  }
  const def = definitionOf(kind)
  const sig: NodeSignature = signatureId ? signatureOf(kind, signatureId) : def.defaultSignature
  const sampleNode = makeNode(kind, 0, 0, sig.id)
  const paramByKey = new Map(sig.params.map(p => [p.key, p]))
  const isAgg = isAggregateKind(kind)

  const selectable = def.selectableSignatures().slice(0, 48).map(item => ({
    id: item.id,
    display: formatSignature(item),
    inputs: item.inputs.map(p => ({
      key: p.key,
      label: p.label,
      type: p.type,
      wgslType: portTypeName(p.type),
    })),
    outputs: item.outputs.map(p => ({
      key: p.key ?? '',
      label: p.label,
      type: p.type,
      wgslType: portTypeName(p.type),
    })),
  }))

  return {
    kind,
    label: nodeLabel({ kind, signature: sig.id }),
    en: nodeEn({ kind, signature: sig.id }),
    subtitle: nodeSubtitle({ kind, signature: sig.id }),
    domain: isAgg ? 'aggregate' : (DOMAIN_BY_KIND.get(kind) ?? 'math'),
    category: isAgg ? '自定义节点' : (CATEGORY_NAME_BY_KIND.get(kind) ?? def.group),
    color: def.color,
    description: def.description ?? '',
    ...(def.formula ? { formula: def.formula } : {}),
    isPolymorphic: def.isPolymorphic,
    signatureSelectable: Boolean(def.signatureSelectable),
    allowedInAggregate: isAgg || isBuiltinAllowedInAggregate(kind),
    spatial: Boolean(def.spatial),
    animated: Boolean(def.animated),
    defaultSignatureId: def.defaultSignature.id,
    genericClauses: def.scheme.clauses.map(clause => wgslSolver.formatClause(clause)),
    selectableSignatures: selectable,
    activeSignature: {
      id: sig.id,
      display: formatSignature(sig),
      inputs: sig.inputs.map(p =>
        serializePort(sampleNode, 'in', p.key, p.label, p.type, paramByKey.get(p.key)),
      ),
      outputs: sig.outputs.map(p =>
        serializePort(sampleNode, 'out', p.key ?? '', p.label, p.type, undefined),
      ),
      params: sig.params.map(p => serializeParamSpec(sampleNode, p, sig.defaults[p.key])),
    },
  }
}

/** 序列化单个已求解节点（附带端口连接态、绑定名称与实时 GPU 读数）。 */
export function serializeGraphNode(
  resolvedNode: GNode,
  rawNode: GNode | undefined,
  connectedInputs: ReadonlySet<string>,
  uniformNames: ReadonlyMap<string, string>,
  attributeNames: ReadonlyMap<string, string>,
  readoutValue?: string,
): GraphNodeInfo {
  const sig = nodeSignature(resolvedNode)
  const refId = typeof resolvedNode.params.refId === 'string' ? resolvedNode.params.refId : ''
  const boundName =
    resolvedNode.kind === 'uniform'
      ? uniformNames.get(refId)
      : resolvedNode.kind === 'attribute'
        ? attributeNames.get(refId)
        : undefined
  const paramByKey = new Map(paramsOf(resolvedNode).map(p => [p.key, p]))

  return {
    id: resolvedNode.id,
    kind: resolvedNode.kind,
    label: nodeLabel(resolvedNode),
    x: resolvedNode.x,
    y: resolvedNode.y,
    signature: sig.id,
    ...(rawNode?.signature ? { rawSignature: rawNode.signature } : {}),
    params: { ...resolvedNode.params },
    ...(resolvedNode.preview !== undefined ? { preview: resolvedNode.preview } : {}),
    ...(resolvedNode.previewShape !== undefined ? { previewShape: resolvedNode.previewShape } : {}),
    inputs: inputsOf(resolvedNode).map(p => ({
      ...serializePort(resolvedNode, 'in', p.key, p.label, p.type, paramByKey.get(p.key), boundName),
      connected: connectedInputs.has(p.key),
    })),
    outputs: outputsOf(resolvedNode).map(p =>
      serializePort(resolvedNode, 'out', p.key ?? '', p.label, p.type, undefined, boundName),
    ),
    ...(readoutValue !== undefined ? { readout: readoutValue } : {}),
  }
}

/** 序列化整张当前活动节点图（包含求解结果、端口类型、参数与可选 GPU 读数）。 */
export function serializeActiveGraph(options: {
  readonly rawGraph: Graph
  readonly resolvedGraph: Graph
  readonly mode: 'shader' | 'aggregate'
  readonly activeAggregate: AggregateNodeDef | null
  readonly uniforms: readonly MaterialUniformDef[]
  readonly attributes: readonly MaterialAttributeDef[]
  readonly readouts?: Readonly<Record<string, string>> | undefined
}): GetGraphResult {
  const check = resolveGraphDetailed(options.rawGraph)
  const rawById = new Map(options.rawGraph.nodes.map(n => [n.id, n]))
  const uniformNames = new Map(options.uniforms.map(u => [u.id, u.name]))
  const attributeNames = new Map(options.attributes.map(a => [a.id, a.name]))
  const connectedByNode = new Map<string, Set<string>>()
  for (const edge of options.resolvedGraph.edges) {
    let set = connectedByNode.get(edge.to)
    if (!set) {
      set = new Set()
      connectedByNode.set(edge.to, set)
    }
    set.add(edge.input)
  }

  const nodes: GraphNodeInfo[] = options.resolvedGraph.nodes.map(node =>
    serializeGraphNode(
      node,
      rawById.get(node.id),
      connectedByNode.get(node.id) ?? new Set<string>(),
      uniformNames,
      attributeNames,
      options.readouts?.[node.id],
    ),
  )
  const edges: GraphEdgeInfo[] = options.resolvedGraph.edges.map(edge => ({
    from: edge.from,
    ...(edge.output !== undefined ? { output: edge.output } : {}),
    to: edge.to,
    input: edge.input,
  }))

  return {
    mode: options.mode,
    aggregateId: options.activeAggregate?.id ?? null,
    aggregateName: options.activeAggregate?.name ?? null,
    resolvedOk: check.ok,
    ...(!check.ok ? { resolveError: check.diagnostic.message } : {}),
    nodes,
    edges,
  }
}

/** 序列化材质级内置与自定义 `Uniform` / `Attribute` 及内置测试纹理清单。 */
export function serializeMaterialDefs(
  customUniforms: readonly MaterialUniformDef[],
  customAttributes: readonly MaterialAttributeDef[],
): MaterialDefsResult {
  return {
    builtinUniforms: BUILTIN_MATERIAL_UNIFORMS.map(u => ({
      id: u.id,
      name: u.name,
      type: u.type,
      wgslType: typeName(u.type),
      label: u.description,
    })),
    customUniforms: customUniforms.map(u => ({
      id: u.id,
      name: u.name,
      type: u.type,
      wgslType: portTypeName(u.type),
      value: u.value,
      ...(isTextureUniformType(u.type)
        ? {
            colorSpace: u.colorSpace ?? defaultTextureColorSpaceFor(u.type),
            wrap: u.wrap ?? 'repeat',
            filter: u.filter ?? 'linear',
          }
        : {}),
    })),
    builtinAttributes: BUILTIN_MATERIAL_ATTRIBUTES.map(a => ({
      id: a.id,
      name: a.name,
      type: a.type,
      wgslType: typeName(a.type),
      label: a.description,
    })),
    customAttributes: customAttributes.map(a => ({
      id: a.id,
      name: a.name,
      type: a.type,
      wgslType: typeName(a.type),
    })),
    builtinTextures: ALL_BUILTIN_TEXTURE_ASSETS.map(t => ({ id: t.id, label: t.label, kind: t.kind })),
  }
}

/** 序列化单个自定义聚合节点摘要。 */
export function serializeAggregateSummary(
  agg: AggregateNodeDef,
  scope: 'document' | 'library' | 'both',
): AggregateSummaryInfo {
  return {
    id: agg.id,
    kind: aggregateKindOf(agg.id),
    name: agg.name,
    en: agg.en ?? '',
    ...(agg.description ? { description: agg.description } : {}),
    color: agg.color ?? '#38bdf8',
    scope,
    nodeCount: agg.graph.nodes.length,
    edgeCount: agg.graph.edges.length,
    inputs: agg.inputs.map(p => ({
      key: p.key,
      label: p.label,
      type: p.type,
      wgslType: typeName(p.type),
      ...(p.defaultValue !== undefined ? { defaultValue: p.defaultValue } : {}),
      ...(p.previewSource ? { previewSource: p.previewSource } : {}),
      ...(p.description ? { description: p.description } : {}),
    })),
    outputs: agg.outputs.map(p => ({
      key: p.key,
      label: p.label,
      type: p.type,
      wgslType: typeName(p.type),
      ...(p.description ? { description: p.description } : {}),
    })),
  }
}

/** 判断目标节点 kind 是否在当前工作台模式下合法，并提取其内部聚合 ID（若有）。 */
export function extractAggregateId(kind: Kind): string | null {
  return isAggregateKind(kind) ? aggregateIdFromKind(kind) : null
}
