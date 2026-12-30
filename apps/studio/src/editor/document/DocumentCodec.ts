/**
 * 繁星（Starry）文档序列化与反序列化编解码门面（以发布版本号 `0.1.0` 标记文档与节点版本）。
 * 职责编排：
 * - 发布版版本检测与规整委托至 `./VersionMigration`；
 * - 全节点与结构严格校验委托至独立只读模块 `./DocumentValidator`；
 * - 仅在版本受支持且全部节点检查无误后才写入 IndexedDB 贴图缓存并产出可加载的 `DocumentState`。
 */

import type { CanvasFrame } from '@starry/node-canvas'
import {
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  type AggregateNodeDef,
  type Graph,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../../graph'
import { getAssetDataUrl, putAssetBlob, putAssetDataUrl } from '../../gpu/assets/AssetBlobStore'
import type { TextureAssetRecord } from '../../gpu/types'
import type { ShowcaseId } from '../../showcase'
import { validateAggregateDefsStrict, validateDocumentStrict } from './DocumentValidator'
import {
  DOCUMENT_SCHEMA_VERSION,
  formatVersionLabel,
  isSupportedReleaseVersion,
  migrateRawDocument,
  normalizeRawAggregates,
  type DocumentConversionInfo,
} from './VersionMigration'

export { DOCUMENT_SCHEMA_VERSION, formatVersionLabel, type DocumentConversionInfo }

/** 工作室统一文档模式：三维材质着色器编辑或独立自定义纯运算聚合节点编辑。 */
export type DocumentMode = 'shader' | 'aggregate'

/** 存盘文档结构（包含模式、节点图、内嵌聚合节点定义、材质级 Uniform/Attribute 与位图贴图元数据）。 */
export interface DocumentState {
  mode?: DocumentMode | undefined
  name: string
  preset?: ShowcaseId | undefined
  graph: Graph
  frames?: CanvasFrame[] | undefined
  assets?: Record<string, TextureAssetRecord> | undefined
  uniforms?: MaterialUniformDef[] | undefined
  attributes?: MaterialAttributeDef[] | undefined
  aggregates?: AggregateNodeDef[] | undefined
  rootAggregateId?: string | undefined
}

/** 文档解析与严格校验结果（支持区分版本兼容转换与全节点校验失败原因）。 */
export type ParseDocumentResult =
  | {
      readonly ok: true
      readonly document: DocumentState
      readonly conversion: DocumentConversionInfo
    }
  | {
      readonly ok: false
      readonly error: string
      readonly conversion: DocumentConversionInfo
    }

/** 独立自定义聚合节点导入解析结果。 */
export type ParseAggregateImportResult =
  | {
      readonly ok: true
      readonly root: AggregateNodeDef
      readonly bundle: AggregateNodeDef[]
      readonly conversion: DocumentConversionInfo
    }
  | {
      readonly ok: false
      readonly error: string
      readonly conversion: DocumentConversionInfo
    }

/** 个人本地聚合节点库加载结果。 */
export type ParseAggregateLibraryResult =
  | {
      readonly ok: true
      readonly aggregates: AggregateNodeDef[]
      readonly converted: boolean
    }
  | {
      readonly ok: false
      readonly error: string
    }

function formatParseError(conversion: DocumentConversionInfo, reason: string): string {
  if (conversion.unsupportedVersion) {
    const src = formatVersionLabel(conversion.sourceVersion)
    return `文档版本（${src}）不受支持，当前仅兼容发布版 v${conversion.targetVersion}`
  }
  if (conversion.versionIncompatible) {
    const src = formatVersionLabel(conversion.sourceVersion)
    return `文档版本（${src} → v${conversion.targetVersion}）规整后节点检查未通过：${reason}`
  }
  return `节点图检查未通过：${reason}`
}

/** 将文档内嵌的 `dataUrl` / `blob` 载荷转存至 IndexedDB `AssetBlobStore`，返回仅保留轻量元数据的资产字典。 */
function stripAndStashInlineAssets(
  assets: Record<string, TextureAssetRecord> | undefined,
): Record<string, TextureAssetRecord> | undefined {
  if (!assets) return undefined
  const clean: Record<string, TextureAssetRecord> = {}
  for (const [id, rec] of Object.entries(assets)) {
    if (rec.blob) {
      void putAssetBlob(id, rec.blob)
    } else if (rec.dataUrl) {
      try {
        void putAssetDataUrl(id, rec.dataUrl)
      } catch {
        /* 异常 DataURL 已在校验阶段拦截，此处仅做兜底保护 */
      }
    }
    clean[id] = {
      name: rec.name,
      ...(rec.width !== undefined ? { width: rec.width } : {}),
      ...(rec.height !== undefined ? { height: rec.height } : {}),
      ...(rec.layers !== undefined ? { layers: rec.layers } : {}),
      ...(rec.flipY !== undefined ? { flipY: rec.flipY } : {}),
      ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/**
 * 解析 JSON 文本为 `DocumentState`：
 * 1. 检查文档发布版本号（当前仅支持发布版 `0.1.0` 及 `0.1.0` 初版数字标记 `3`）并执行安全规整；
 * 2. 调用独立检查模块 `validateDocumentStrict` 对全部节点与约束执行零副作用严格检查；
 * 3. 仅当全部检查无误时才写入贴图缓存并返回可加载文档，否则拒绝加载并给出精确失败原因。
 */
export function parseDocumentDetailed(text: string): ParseDocumentResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return {
      ok: false,
      error: 'JSON 语法无效，无法解析节点图文件',
      conversion: {
        sourceVersion: null,
        targetVersion: DOCUMENT_SCHEMA_VERSION,
        versionIncompatible: false,
        unsupportedVersion: false,
        converted: false,
        notes: [],
      },
    }
  }

  const conversion = migrateRawDocument(value)
  if (conversion.unsupportedVersion) {
    return {
      ok: false,
      error: formatParseError(conversion, ''),
      conversion,
    }
  }

  const check = validateDocumentStrict(value)
  if (!check.ok) {
    return {
      ok: false,
      error: formatParseError(conversion, check.reason),
      conversion,
    }
  }

  const doc = value as DocumentState
  const mode: DocumentMode = doc.mode === 'aggregate' ? 'aggregate' : 'shader'
  const cleanAssets = stripAndStashInlineAssets(doc.assets)
  const aggregates = doc.aggregates && doc.aggregates.length > 0 ? doc.aggregates : undefined
  if (mode === 'aggregate') {
    const rootAgg = aggregates?.find(a => a.id === doc.rootAggregateId)
    return {
      ok: true,
      document: {
        mode: 'aggregate',
        name: doc.name,
        ...(doc.preset ? { preset: doc.preset } : {}),
        graph: rootAgg ? rootAgg.graph : { nodes: [], edges: [] },
        aggregates,
        rootAggregateId: doc.rootAggregateId,
      },
      conversion,
    }
  }
  return {
    ok: true,
    document: {
      mode: 'shader',
      name: doc.name,
      ...(doc.preset ? { preset: doc.preset } : {}),
      graph: doc.graph,
      ...(doc.frames && doc.frames.length > 0 ? { frames: doc.frames } : {}),
      ...(cleanAssets ? { assets: cleanAssets } : {}),
      ...(doc.uniforms && doc.uniforms.length > 0 ? { uniforms: doc.uniforms } : {}),
      ...(doc.attributes && doc.attributes.length > 0 ? { attributes: doc.attributes } : {}),
      ...(aggregates ? { aggregates } : {}),
    },
    conversion,
  }
}

/** 序列化轻量文档快照为带发布版本号（`0.1.0`）的格式化 JSON 字符串（供导出 `.starry.json`）。 */
export function serializeDocument(doc: DocumentState): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...doc }, null, 2)
}

/** 序列化紧凑文档快照为带发布版本号（`0.1.0`）的单行 JSON 字符串（供 `localStorage` 本地自动保存）。 */
export function serializeDocumentCompact(doc: DocumentState): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...doc })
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

/** 解析单个独立聚合节点 JSON 文件（带发布版版本检查与全节点严格校验诊断）。 */
export function parseAggregateImportDetailed(text: string): ParseAggregateImportResult {
  const parsedRes = parseDocumentDetailed(text)
  if (!parsedRes.ok) {
    return { ok: false, error: parsedRes.error, conversion: parsedRes.conversion }
  }
  const parsed = parsedRes.document
  const list = parsed.aggregates ?? []
  if (list.length === 0) {
    return {
      ok: false,
      error: '文件中不包含自定义节点定义',
      conversion: parsedRes.conversion,
    }
  }
  const root =
    (parsed.rootAggregateId ? list.find(a => a.id === parsed.rootAggregateId) : undefined) ?? list.at(-1)!
  const orderedIds = collectTransitiveAggregateIds([root.id], list)
  const byId = new Map(list.map(a => [a.id, a]))
  const bundle = orderedIds
    .map(id => byId.get(id))
    .filter((item): item is AggregateNodeDef => item !== undefined)
    .map(cloneAggregateDef)
  return {
    ok: true,
    root: cloneAggregateDef(root),
    bundle,
    conversion: parsedRes.conversion,
  }
}

/** 解析本地持久化的个人自定义聚合节点库（兼容带发布版本号对象封装与 `0.1.0` 初版裸数组格式）。 */
export function parseAggregateLibraryDetailed(rawText: string): ParseAggregateLibraryResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, error: '个人自定义节点库 JSON 格式无效' }
  }

  let list: unknown = parsed
  let versionUpgraded = false
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const envelope = parsed as Record<string, unknown>
    if (!isSupportedReleaseVersion(envelope.version)) {
      return {
        ok: false,
        error: `个人自定义节点库版本不受支持，当前仅兼容发布版 v${DOCUMENT_SCHEMA_VERSION}`,
      }
    }
    list = envelope.aggregates
    versionUpgraded = envelope.version !== DOCUMENT_SCHEMA_VERSION
  } else if (Array.isArray(parsed)) {
    // 兼容 0.1.0 初版直接持久化的裸数组格式，读取通过校验后自动升级为带发布版本号封装
    versionUpgraded = true
  }

  const normalized = normalizeRawAggregates(list)
  const check = validateAggregateDefsStrict(list)
  if (!check.ok) {
    return { ok: false, error: check.reason }
  }
  return {
    ok: true,
    aggregates: (list as AggregateNodeDef[]).map(cloneAggregateDef),
    converted: versionUpgraded || normalized.converted,
  }
}

/** 序列化带发布版本号标记的个人自定义聚合节点库 JSON 字符串。 */
export function serializeAggregateLibrary(list: readonly AggregateNodeDef[]): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, aggregates: list })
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
      ...(rec.layers !== undefined ? { layers: rec.layers } : {}),
      ...(rec.flipY !== undefined ? { flipY: rec.flipY } : {}),
      ...(dataUrl !== undefined ? { dataUrl } : {}),
    }
  }
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...doc, assets: hydrated }, null, 2)
}
