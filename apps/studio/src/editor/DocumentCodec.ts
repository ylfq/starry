/**
 * 繁星（Starry）文档序列化与反序列化编解码门面（v3，支持旧版与不兼容版本尝试转换）。
 * 职责编排：
 * - 版本检测与兼容转换委托至 `./LegacyMigration`；
 * - 全节点与结构严格校验委托至独立只读模块 `./DocumentValidator`；
 * - 仅在全部节点检查无误后才写入 IndexedDB 贴图缓存并产出可加载的 `DocumentState`。
 */

import {
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  type AggregateNodeDef,
  type Graph,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../graph'
import {
  getAssetDataUrl,
  putAssetBlob,
  putAssetDataUrl,
  type TextureAssetRecord,
} from '../gpu'
import type { ShowcaseId } from '../showcase'
import {
  isValidAggregateDefs,
  validateAggregateDefsStrict,
  validateDocumentStrict,
  type ValidationResult,
} from './DocumentValidator'
import {
  DOCUMENT_SCHEMA_VERSION,
  migrateRawAggregates,
  migrateRawDocument,
  type DocumentConversionInfo,
} from './LegacyMigration'

export {
  DOCUMENT_SCHEMA_VERSION,
  isValidAggregateDefs,
  validateAggregateDefsStrict,
  validateDocumentStrict,
  type DocumentConversionInfo,
  type ValidationResult,
}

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

function formatVersionLabel(version: number | null): string {
  return version !== null ? `v${version}` : '未知/旧版'
}

function formatParseError(conversion: DocumentConversionInfo, reason: string): string {
  if (conversion.versionIncompatible) {
    const src = formatVersionLabel(conversion.sourceVersion)
    return `文档版本（${src}）与当前版本（v${conversion.targetVersion}）不兼容，尝试转换后节点检查未通过：${reason}`
  }
  return `节点图检查未通过：${reason}`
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
      ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/**
 * 解析 JSON 文本为 `DocumentState`：
 * 1. 当文档版本号与当前版本（v3）不一致或包含历史遗留结构时，先调用 `migrateRawDocument` 尝试兼容转换；
 * 2. 调用独立检查模块 `validateDocumentStrict` 对**所有节点**与约束执行零副作用严格检查；
 * 3. **仅当全部节点检查无误时才写入贴图缓存并返回可加载文档**，否则拒绝加载并给出精确失败原因。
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
        converted: false,
        notes: [],
      },
    }
  }

  const conversion = migrateRawDocument(value)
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
      ...(cleanAssets ? { assets: cleanAssets } : {}),
      ...(doc.uniforms && doc.uniforms.length > 0 ? { uniforms: doc.uniforms } : {}),
      ...(doc.attributes && doc.attributes.length > 0 ? { attributes: doc.attributes } : {}),
      ...(aggregates ? { aggregates } : {}),
    },
    conversion,
  }
}

/** 解析 JSON 文本为经过兼容转换、全节点严格检查且已将内嵌位图沉降入 IndexedDB 的 `DocumentState`。 */
export function parseDocument(text: string): DocumentState {
  const result = parseDocumentDetailed(text)
  if (!result.ok) throw new Error(result.error)
  return result.document
}

/** 序列化轻量文档快照为带版本号（v3）的格式化 JSON 字符串（供导出 `.starry.json`）。 */
export function serializeDocument(doc: DocumentState): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...doc }, null, 2)
}

/** 序列化紧凑文档快照为带版本号（v3）的单行 JSON 字符串（供 `localStorage` 本地自动保存）。 */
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

/** 解析单个独立聚合节点 JSON 文件（带版本转换摘要与全节点严格校验诊断）。 */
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

/** 解析单个独立聚合节点 JSON 文件（支持独立聚合文档或携带聚合定义的项目文档），返回根聚合节点与依赖清单。 */
export function parseAggregateImport(text: string): {
  root: AggregateNodeDef
  bundle: AggregateNodeDef[]
} {
  const res = parseAggregateImportDetailed(text)
  if (!res.ok) throw new Error(res.error)
  return { root: res.root, bundle: res.bundle }
}

/** 解析本地持久化的个人自定义聚合节点库：先尝试兼容转换，仅当全部自定义节点与子图检查无误时才放行加载。 */
export function parseAggregateLibraryDetailed(rawText: string): ParseAggregateLibraryResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, error: '个人自定义节点库 JSON 格式无效' }
  }
  const migration = migrateRawAggregates(parsed)
  const check = validateAggregateDefsStrict(parsed)
  if (!check.ok) {
    return { ok: false, error: check.reason }
  }
  return {
    ok: true,
    aggregates: (parsed as AggregateNodeDef[]).map(cloneAggregateDef),
    converted: migration.converted,
  }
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
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...doc, assets: hydrated }, null, 2)
}
