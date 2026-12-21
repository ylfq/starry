/**
 * 繁星（Starry）文档序列化、反序列化与结构校验编解码器（v3，完整向后兼容 v1/v2）。
 * 统一支持「着色器编辑（shader）」与「自定义聚合节点（aggregate）」两种文档模式：
 * - 着色器文档包含 `materialOutput` / `mrtOutput` / `vertexOutput`、材质级 `Uniform` / `Attribute` 与可选的内嵌 `aggregates`；
 * - 聚合节点文档严格校验纯运算白名单、专属 `aggregateInput` / `aggregateOutput` 锚点及无环嵌套（DAG）。
 */

import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  hasSignature,
  isAggregateAnchorKind,
  isAggregatePortMathType,
  isAllowedInAggregate,
  isAttributeMathType,
  isKind,
  isUniformMathType,
  nodeSignature,
  normalizePreviewSource,
  resolveGraph,
  sanitizeAggregatePortKey,
  sanitizeShaderIdent,
  signatureOf,
  validateAggregateDag,
  withAggregateInterface,
  withScopedAggregates,
  type AggregateNodeDef,
  type AggregatePortDef,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
} from '../graph'
import {
  getAssetDataUrl,
  putAssetBlob,
  putAssetDataUrl,
  type TextureAssetRecord,
} from '../gpu'
import { isScalarType, laneCount, validLane, type MathType } from '../math'
import { isShowcaseId, type ShowcaseId } from '../showcase'
import { migrateRawDocument } from './LegacyMigration'
import { isValidParamValue } from './ParameterFormat'

/** 工作室统一文档模式：三维材质着色器编辑或独立自定义纯运算聚合节点编辑。 */
export type DocumentMode = 'shader' | 'aggregate'

/** 存盘文档结构（包含模式、节点图、内嵌聚合节点定义、材质级 Uniform/Attribute 与位图贴图元数据）。 */
export interface DocumentState {
  mode?: DocumentMode | undefined
  name: string
  preset?: ShowcaseId | undefined
  graph: Graph
  assets?: Record<string, TextureAssetRecord> | undefined
  uniforms?: MaterialUniformDef[] | undefined
  attributes?: MaterialAttributeDef[] | undefined
  aggregates?: AggregateNodeDef[] | undefined
  rootAggregateId?: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验非默认签名的参数覆盖表（仅允许保存有效签名的有效参数子集）。 */
function validOverrides(kind: Kind, baseSignature: string, overrides: unknown): boolean {
  if (!isRecord(overrides)) return false
  for (const [sigId, values] of Object.entries(overrides)) {
    if (sigId === baseSignature || !hasSignature(kind, sigId) || !isRecord(values)) return false
    const sig = signatureOf(kind, sigId)
    for (const [key, value] of Object.entries(values)) {
      const param = sig.params.find(p => p.key === key)
      if (!param || !isValidParamValue(param, value)) return false
    }
  }
  return true
}

/** 校验单个节点对象的标识、坐标、签名及全部参数合法性（缺失的新增默认配置参数在迁移期自动补齐）。 */
function isValidNode(value: unknown): value is GNode {
  if (!isRecord(value) || !isKind(value.kind) || typeof value.id !== 'string' || !value.id) return false
  if (typeof value.x !== 'number' || typeof value.y !== 'number' || !Number.isFinite(value.x + value.y)) return false
  if (value.preview !== undefined && typeof value.preview !== 'boolean') return false
  if (value.previewShape !== undefined && value.previewShape !== 'plane' && value.previewShape !== 'sphere') {
    return false
  }
  if (value.signature !== undefined && (typeof value.signature !== 'string' || !hasSignature(value.kind, value.signature)))
    return false
  const sig = signatureOf(value.kind, value.signature)
  const params = value.params
  if (!isRecord(params)) return false
  for (const p of sig.params) {
    if (params[p.key] === undefined && sig.defaults[p.key] !== undefined) {
      params[p.key] = Array.isArray(sig.defaults[p.key]) ? [...(sig.defaults[p.key] as number[])] : sig.defaults[p.key]
    }
    if (!isValidParamValue(p, params[p.key])) return false
  }
  return value.overloadParams === undefined || validOverrides(value.kind, sig.id, value.overloadParams)
}

/** 校验单条连线对象的端口引用字段类型。 */
function isValidEdge(value: unknown): value is Edge {
  return (
    isRecord(value) &&
    typeof value.from === 'string' &&
    typeof value.to === 'string' &&
    typeof value.input === 'string' &&
    (value.output === undefined || typeof value.output === 'string')
  )
}

/** 校验材质级 `Uniform` 或聚合端口默认值是否与其声明的 `MathType` 严格匹配。 */
function isValidMaterialUniformValue(type: MathType, value: unknown): value is MaterialUniformValue {
  if (type === 'bool') return typeof value === 'boolean'
  if (isScalarType(type)) return typeof value === 'number' && validLane(value, type)
  return (
    Array.isArray(value) &&
    value.length === laneCount(type) &&
    value.every(item => typeof item === 'number' && validLane(item, type))
  )
}

/** 校验材质级预定义 `Uniform` 列表（唯一 ID、唯一合法标识符名称、合法类型与默认值）。 */
function isValidMaterialUniforms(value: unknown): value is MaterialUniformDef[] {
  if (!Array.isArray(value) || value.length > 64) return false
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return false
    if (typeof item.id !== 'string' || !item.id || item.id.length > 64 || ids.has(item.id)) return false
    if (
      typeof item.name !== 'string' ||
      !item.name ||
      item.name.length > 64 ||
      sanitizeShaderIdent(item.name, '') !== item.name ||
      names.has(item.name)
    ) {
      return false
    }
    if (!isUniformMathType(item.type) || !isValidMaterialUniformValue(item.type, item.value)) return false
    ids.add(item.id)
    names.add(item.name)
  }
  return true
}

/** 校验材质级预定义 `Attribute` 列表（唯一 ID、唯一合法标识符名称与合法顶点属性数值类型）。 */
function isValidMaterialAttributes(value: unknown): value is MaterialAttributeDef[] {
  if (!Array.isArray(value) || value.length > 64) return false
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return false
    if (typeof item.id !== 'string' || !item.id || item.id.length > 64 || ids.has(item.id)) return false
    if (
      typeof item.name !== 'string' ||
      !item.name ||
      item.name.length > 64 ||
      sanitizeShaderIdent(item.name, '') !== item.name ||
      names.has(item.name)
    ) {
      return false
    }
    if (!isAttributeMathType(item.type)) return false
    ids.add(item.id)
    names.add(item.name)
  }
  return true
}

/** 校验聚合节点端口列表（唯一端口键、合法 WGSL 类型与默认值）。 */
function isValidAggregatePorts(value: unknown, isInput: boolean): value is AggregatePortDef[] {
  if (!Array.isArray(value)) return false
  if (isInput ? value.length > 16 : value.length < 1 || value.length > 16) return false
  const keys = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return false
    if (
      typeof item.key !== 'string' ||
      !item.key ||
      item.key.length > 40 ||
      sanitizeAggregatePortKey(item.key, '') !== item.key ||
      keys.has(item.key)
    ) {
      return false
    }
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 48) return false
    if (!isAggregatePortMathType(item.type)) return false
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 200)) {
      return false
    }
    if (isInput) {
      if (item.defaultValue !== undefined && !isValidMaterialUniformValue(item.type, item.defaultValue)) return false
      if (item.previewSource !== undefined) {
        const norm = normalizePreviewSource(item.previewSource, item.type)
        item.previewSource = norm === 'default' ? undefined : norm
      }
    }
    keys.add(item.key)
  }
  return true
}

/**
 * 将旧版单节点多端口 `aggregateInput`（`params` 无 `portKey` 或出边携带具名 `output`）
 * 透明拆分为新版单端口选择器 `aggregateInput` 节点，确保旧版存档与个人自定义节点库无缝升级。
 */
function migrateLegacyAggregateInputNodes(agg: AggregateNodeDef): void {
  const rawNodes = agg.graph.nodes as unknown[]
  const rawEdges = agg.graph.edges as unknown[]
  const portByKey = new Map(agg.inputs.map(p => [p.key, p]))
  const usedIds = new Set<string>()
  for (const n of rawNodes) {
    if (isRecord(n) && typeof n.id === 'string') usedIds.add(n.id)
  }

  let mutated = false
  const nextNodes: unknown[] = []
  const dropEdgeSet = new Set<unknown>()

  for (const raw of rawNodes) {
    if (!isRecord(raw) || raw.kind !== AGGREGATE_INPUT_KIND || typeof raw.id !== 'string') {
      nextNodes.push(raw)
      continue
    }
    const rawParams = isRecord(raw.params) ? raw.params : {}
    const outEdges = rawEdges.filter(e => isRecord(e) && e.from === raw.id) as Record<string, unknown>[]
    const hasNamedOutEdges = outEdges.some(e => typeof e.output === 'string' && e.output.length > 0)
    const isLegacy = !Object.hasOwn(rawParams, 'portKey') || hasNamedOutEdges
    if (!isLegacy) {
      nextNodes.push(raw)
      continue
    }

    mutated = true
    const referencedKeys: string[] = []
    for (const edge of outEdges) {
      if (typeof edge.output === 'string' && portByKey.has(edge.output) && !referencedKeys.includes(edge.output)) {
        referencedKeys.push(edge.output)
      }
    }
    if (referencedKeys.length === 0) {
      referencedKeys.push(agg.inputs[0]?.key ?? '')
    }

    const baseX = typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : 0
    const baseY = typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : 0
    const keyToNodeId = new Map<string, string>()

    referencedKeys.forEach((portKey, idx) => {
      let nodeId = raw.id as string
      if (idx > 0) {
        let seq = idx + 1
        nodeId = `${raw.id}-${seq}`
        while (usedIds.has(nodeId)) {
          seq++
          nodeId = `${raw.id}-${seq}`
        }
        usedIds.add(nodeId)
      }
      const port = portKey ? portByKey.get(portKey) : undefined
      const migratedNode: Record<string, unknown> = {
        id: nodeId,
        kind: AGGREGATE_INPUT_KIND,
        x: baseX,
        y: baseY + idx * 150,
        params: { portKey: port ? port.key : '' },
      }
      if (port && port.type !== 'scalar') {
        migratedNode.signature = port.type
      }
      nextNodes.push(migratedNode)
      keyToNodeId.set(portKey, nodeId)
    })

    for (const edge of outEdges) {
      const targetKey = typeof edge.output === 'string' ? edge.output : referencedKeys[0] ?? ''
      const mappedNodeId = keyToNodeId.get(targetKey)
      if (mappedNodeId) {
        edge.from = mappedNodeId
        delete edge.output
      } else {
        dropEdgeSet.add(edge)
      }
    }
  }

  if (mutated) {
    agg.graph.nodes = nextNodes as GNode[]
    if (dropEdgeSet.size > 0) {
      agg.graph.edges = rawEdges.filter(e => !dropEdgeSet.has(e)) as Edge[]
    }
  }
}

/** 校验聚合节点列表结构、纯运算白名单、专属输出锚点唯一性、输入选择器绑定、无环嵌套（DAG）以及子图类型求解。 */
export function isValidAggregateDefs(value: unknown): value is AggregateNodeDef[] {
  if (!Array.isArray(value) || value.length > 64) return false
  const ids = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return false
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)) return false
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 60) return false
    if (item.en !== undefined && (typeof item.en !== 'string' || item.en.length > 48)) return false
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 240)) {
      return false
    }
    if (item.color !== undefined && (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color))) {
      return false
    }
    if (!isValidAggregatePorts(item.inputs, true) || !isValidAggregatePorts(item.outputs, false)) return false
    if (!isRecord(item.graph) || !Array.isArray(item.graph.nodes) || !Array.isArray(item.graph.edges)) return false
    if (item.graph.nodes.length > 256 || item.graph.edges.length > 1024) return false
    migrateLegacyAggregateInputNodes(item as unknown as AggregateNodeDef)
    ids.add(item.id)
  }

  const list = value as AggregateNodeDef[]
  if (!validateAggregateDag(list)) return false

  return withScopedAggregates(list, () => {
    for (const agg of list) {
      const ok = withAggregateInterface(agg, () => {
        const { nodes, edges } = agg.graph
        if (!nodes.every(isValidNode) || !edges.every(isValidEdge)) return false
        const outCount = nodes.filter(n => n.kind === AGGREGATE_OUTPUT_KIND).length
        if (outCount !== 1) return false
        if (!nodes.every(n => isAllowedInAggregate(n.kind, agg.id, list))) return false
        const inputPortsByKey = new Map(agg.inputs.map(p => [p.key, p]))
        for (const n of nodes) {
          if (n.kind !== AGGREGATE_INPUT_KIND) continue
          const pk = typeof n.params.portKey === 'string' ? n.params.portKey : ''
          if (pk) {
            const port = inputPortsByKey.get(pk)
            if (!port) return false
            if (nodeSignature(n).output !== port.type) return false
          } else if (nodeSignature(n).output !== 'scalar') {
            return false
          }
        }
        return resolveGraph({ nodes, edges }) !== null
      })
      if (!ok) return false
    }
    return true
  })
}

/** 校验可选的贴图资产字典结构与体积上限（兼容仅含元数据的本地记录与内嵌 `dataUrl` 的跨设备归档）。 */
function isValidAssets(value: unknown): value is Record<string, TextureAssetRecord> {
  if (!isRecord(value)) return false
  const entries = Object.entries(value)
  if (entries.length > 32) return false
  for (const [key, rec] of entries) {
    if (!key.startsWith('asset:') || key.length > 64 || !isRecord(rec)) return false
    if (typeof rec.name !== 'string' || rec.name.length > 120) return false
    if (rec.dataUrl !== undefined) {
      if (
        typeof rec.dataUrl !== 'string' ||
        !rec.dataUrl.startsWith('data:image/') ||
        rec.dataUrl.length > 12_000_000
      ) {
        return false
      }
    }
    if (rec.rev !== undefined && (typeof rec.rev !== 'number' || !Number.isFinite(rec.rev))) return false
    if (rec.width !== undefined && (typeof rec.width !== 'number' || rec.width < 1 || rec.width > 8192)) return false
    if (rec.height !== undefined && (typeof rec.height !== 'number' || rec.height < 1 || rec.height > 8192)) return false
  }
  return true
}

/** 将文档内嵌的 `dataUrl` / `blob` 载荷转存至 IndexedDB `AssetBlobStore`，返回仅保留轻量元数据的资产字典。 */
export function stripAndStashInlineAssets(
  assets: Record<string, TextureAssetRecord> | undefined,
): Record<string, TextureAssetRecord> | undefined {
  if (!assets) return undefined
  const clean: Record<string, TextureAssetRecord> = {}
  for (const [id, rec] of Object.entries(assets)) {
    if (rec.blob) {
      void putAssetBlob(id, rec.blob)
    } else if (rec.dataUrl) {
      void putAssetDataUrl(id, rec.dataUrl)
    }
    clean[id] = {
      name: rec.name,
      ...(rec.width !== undefined ? { width: rec.width } : {}),
      ...(rec.height !== undefined ? { height: rec.height } : {}),
      ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/** 先校验文档基础结构与聚合节点定义，再按文档模式（着色器或独立聚合节点）执行整图类型求解验证。 */
function isDocument(value: unknown): value is DocumentState {
  if (!isRecord(value) || typeof value.name !== 'string') return false
  if (value.preset !== undefined && !isShowcaseId(value.preset)) return false
  const mode: DocumentMode = value.mode === 'aggregate' ? 'aggregate' : 'shader'
  if (value.mode !== undefined && value.mode !== 'shader' && value.mode !== 'aggregate') return false
  if (value.assets !== undefined && !isValidAssets(value.assets)) return false
  if (value.uniforms !== undefined && !isValidMaterialUniforms(value.uniforms)) return false
  if (value.attributes !== undefined && !isValidMaterialAttributes(value.attributes)) return false
  if (value.aggregates !== undefined && !isValidAggregateDefs(value.aggregates)) return false

  const aggregates = (value.aggregates as AggregateNodeDef[] | undefined) ?? []

  if (mode === 'aggregate') {
    if (typeof value.rootAggregateId !== 'string' || !aggregates.some(a => a.id === value.rootAggregateId)) {
      return false
    }
    return true
  }

  if (!isRecord(value.graph)) return false
  const { nodes, edges } = value.graph
  if (!Array.isArray(nodes) || nodes.length > 256 || !Array.isArray(edges) || edges.length > 1024) return false

  return withScopedAggregates(aggregates, () => {
    if (!nodes.every(isValidNode) || !edges.every(isValidEdge)) return false
    // 着色器主图严禁出现聚合专属输入/输出锚点节点
    if (nodes.some(n => isAggregateAnchorKind(n.kind))) return false
    const matCount = nodes.filter(n => n.kind === 'materialOutput').length
    const mrtCount = nodes.filter(n => n.kind === 'mrtOutput').length
    const vertCount = nodes.filter(n => n.kind === 'vertexOutput').length
    return (
      matCount <= 1 &&
      mrtCount <= 1 &&
      vertCount <= 1 &&
      matCount + mrtCount >= 1 &&
      resolveGraph({ nodes, edges }) !== null
    )
  })
}

/** 解析 JSON 文本为经过兼容迁移、严格验证且已将内嵌位图沉降入 IndexedDB 的 `DocumentState`。 */
export function parseDocument(text: string): DocumentState {
  const value: unknown = JSON.parse(text)
  migrateRawDocument(value)
  if (!isDocument(value)) throw new Error('无效的繁星（Starry）节点图')
  const mode: DocumentMode = value.mode === 'aggregate' ? 'aggregate' : 'shader'
  const cleanAssets = stripAndStashInlineAssets(value.assets)
  const aggregates = value.aggregates && value.aggregates.length > 0 ? value.aggregates : undefined
  if (mode === 'aggregate') {
    const rootAgg = aggregates?.find(a => a.id === value.rootAggregateId)
    return {
      mode: 'aggregate',
      name: value.name,
      ...(value.preset ? { preset: value.preset } : {}),
      graph: rootAgg ? rootAgg.graph : { nodes: [], edges: [] },
      aggregates,
      rootAggregateId: value.rootAggregateId,
    }
  }
  return {
    mode: 'shader',
    name: value.name,
    ...(value.preset ? { preset: value.preset } : {}),
    graph: value.graph,
    ...(cleanAssets ? { assets: cleanAssets } : {}),
    ...(value.uniforms && value.uniforms.length > 0 ? { uniforms: value.uniforms } : {}),
    ...(value.attributes && value.attributes.length > 0 ? { attributes: value.attributes } : {}),
    ...(aggregates ? { aggregates } : {}),
  }
}

/** 序列化轻量文档快照为带版本号（v3）的格式化 JSON 字符串。 */
export function serializeDocument(doc: DocumentState): string {
  return JSON.stringify({ version: 3, ...doc }, null, 2)
}

/** 将单个聚合节点（及其全部传递子聚合依赖）序列化为独立可导入的 `.starry.json` 聚合节点文档。 */
export function serializeAggregateDocument(
  root: AggregateNodeDef,
  allAggregates: readonly AggregateNodeDef[],
): string {
  const orderedIds = collectTransitiveAggregateIds([root.id], allAggregates)
  const byId = new Map(allAggregates.map(a => [a.id, a]))
  const bundle = orderedIds
    .map(id => byId.get(id))
    .filter((item): item is AggregateNodeDef => item !== undefined)
    .map(cloneAggregateDef)
  const doc: DocumentState = {
    mode: 'aggregate',
    name: root.name,
    graph: { nodes: [], edges: [] },
    aggregates: bundle,
    rootAggregateId: root.id,
  }
  return serializeDocument(doc)
}

/** 解析单个独立聚合节点 JSON 文件（支持独立聚合文档或携带聚合定义的项目文档），返回根聚合节点与依赖清单。 */
export function parseAggregateImport(text: string): {
  root: AggregateNodeDef
  bundle: AggregateNodeDef[]
} {
  const parsed = parseDocument(text)
  const list = parsed.aggregates ?? []
  if (list.length === 0) {
    throw new Error('文件中不包含自定义节点定义')
  }
  const root =
    (parsed.rootAggregateId ? list.find(a => a.id === parsed.rootAggregateId) : undefined) ?? list.at(-1)!
  const orderedIds = collectTransitiveAggregateIds([root.id], list)
  const byId = new Map(list.map(a => [a.id, a]))
  const bundle = orderedIds
    .map(id => byId.get(id))
    .filter((item): item is AggregateNodeDef => item !== undefined)
    .map(cloneAggregateDef)
  return { root: cloneAggregateDef(root), bundle }
}

/** 从 IndexedDB `AssetBlobStore` 还原全部已引用位图的 Base64 DataURL 后序列化为可跨设备传输的单文件 `.starry.json`。 */
export async function serializeDocumentWithAssets(doc: DocumentState): Promise<string> {
  if (!doc.assets || Object.keys(doc.assets).length === 0) {
    return serializeDocument(doc)
  }
  const hydrated: Record<string, TextureAssetRecord> = {}
  for (const [id, rec] of Object.entries(doc.assets)) {
    const dataUrl = rec.dataUrl ?? (await getAssetDataUrl(id))
    hydrated[id] = {
      name: rec.name,
      ...(rec.width !== undefined ? { width: rec.width } : {}),
      ...(rec.height !== undefined ? { height: rec.height } : {}),
      ...(dataUrl !== undefined ? { dataUrl } : {}),
    }
  }
  return JSON.stringify({ version: 3, ...doc, assets: hydrated }, null, 2)
}
