/**
 * 繁星（Starry）文档序列化、反序列化与结构校验编解码器（v2，完整向后兼容 v1）。
 * 支持独立 `output` / `materialOutput` / `mrtOutput` / `vertexOutput` 终点校验、
 * 材质级预定义 `Uniform` / `Attribute` 表校验，以及内嵌位图贴图字典持久化。
 */

import {
  hasSignature,
  isAttributeMathType,
  isKind,
  isUniformMathType,
  resolveGraph,
  sanitizeShaderIdent,
  signatureOf,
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

/** 存盘文档结构（包含节点图、材质级预定义 Uniform/Attribute 与内嵌贴图资源；类型推断、选中态、播放位置与撤销栈由运行时维护）。 */
export interface DocumentState {
  name: string
  preset: ShowcaseId
  graph: Graph
  assets?: Record<string, TextureAssetRecord>
  uniforms?: MaterialUniformDef[]
  attributes?: MaterialAttributeDef[]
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

/** 校验材质级 `Uniform` 默认值是否与其声明的 `MathType` 严格匹配。 */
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

/** 先校验文档基础结构与规模上限，再按独立输出规则（各自至多 1 个，片元终点总数至少 1 个）及整图类型求解验证。 */
function isDocument(value: unknown): value is DocumentState {
  if (!isRecord(value) || typeof value.name !== 'string' || !isShowcaseId(value.preset)) return false
  if (value.assets !== undefined && !isValidAssets(value.assets)) return false
  if (value.uniforms !== undefined && !isValidMaterialUniforms(value.uniforms)) return false
  if (value.attributes !== undefined && !isValidMaterialAttributes(value.attributes)) return false
  if (!isRecord(value.graph)) return false
  const { nodes, edges } = value.graph
  if (!Array.isArray(nodes) || nodes.length > 256 || !nodes.every(isValidNode)) return false
  if (!Array.isArray(edges) || edges.length > 1024 || !edges.every(isValidEdge)) return false

  const outCount = nodes.filter(n => n.kind === 'output').length
  const matCount = nodes.filter(n => n.kind === 'materialOutput').length
  const mrtCount = nodes.filter(n => n.kind === 'mrtOutput').length
  const vertCount = nodes.filter(n => n.kind === 'vertexOutput').length
  return (
    outCount <= 1 &&
    matCount <= 1 &&
    mrtCount <= 1 &&
    vertCount <= 1 &&
    outCount + matCount + mrtCount >= 1 &&
    resolveGraph({ nodes, edges }) !== null
  )
}

/** 解析 JSON 文本为经过兼容迁移、严格验证且已将内嵌位图沉降入 IndexedDB 的 `DocumentState`。 */
export function parseDocument(text: string): DocumentState {
  const value: unknown = JSON.parse(text)
  migrateRawDocument(value)
  if (!isDocument(value)) throw new Error('无效的繁星（Starry）节点图')
  const cleanAssets = stripAndStashInlineAssets(value.assets)
  return {
    name: value.name,
    preset: value.preset,
    graph: value.graph,
    ...(cleanAssets ? { assets: cleanAssets } : {}),
    ...(value.uniforms && value.uniforms.length > 0 ? { uniforms: value.uniforms } : {}),
    ...(value.attributes && value.attributes.length > 0 ? { attributes: value.attributes } : {}),
  }
}

/** 序列化轻量文档快照为带版本号（v2）的格式化 JSON 字符串。 */
export function serializeDocument(doc: DocumentState): string {
  return JSON.stringify({ version: 2, ...doc }, null, 2)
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
  return JSON.stringify({ version: 2, ...doc, assets: hydrated }, null, 2)
}
