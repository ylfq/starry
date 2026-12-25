/**
 * 繁星（Starry）发布版文档与节点版本检测及规整器。
 *
 * 版本策略：
 * - 以发布版本号（当前 `0.1.0`）统一标记文档与节点结构版本；
 * - 仅保留对已发布版本（`0.1.0` 及其初版发布时写入的整数版本号 `3`）的兼容规整，
 *   不再维护开发原型期历史迁移逻辑；
 * - 对未发布的早期原型版本、缺失版本号或高于当前版本的未知版本号直接标记为不支持，交由编解码器拒绝加载。
 */

import {
  definitionOf,
  hasSignature,
  isAggregatePortMathType,
  isKind,
  normalizePreviewSource,
  resolveAttributeDef,
  resolveUniformDef,
  signatureOf,
  withAggregateInterface,
  withIsolatedAggregates,
  type AggregateNodeDef,
  type AggregatePortDef,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../../graph'
import { isShowcaseId } from '../../showcase'

/** 当前文档与节点结构发布版本号（与工作区发布版本严格对齐）。 */
export const DOCUMENT_SCHEMA_VERSION = '0.2.0' as const

/** 当前支持的文档发布版本号字面量类型。 */
export type DocumentSchemaVersion = typeof DOCUMENT_SCHEMA_VERSION

/** 已发布的历史兼容版本号（0.1.0 与其初版整数标记 3 均无损向上升级至 0.2.0）。 */
const LEGACY_010_VERSION = '0.1.0'
const INITIAL_RELEASE_LEGACY_INT_VERSION = 3

/** 原始文档声明的版本号类型（发布版字符串、初版整数或缺失）。 */
export type RawDocumentVersion = string | number | null

/** 文档版本检测与发布版规整摘要（用于调用方提示用户或生成失败诊断）。 */
export interface DocumentConversionInfo {
  /** 原始文档声明的版本号；缺失或类型非法时为 `null`。 */
  readonly sourceVersion: RawDocumentVersion
  /** 当前编辑器发布的 schema 版本号。 */
  readonly targetVersion: DocumentSchemaVersion
  /** 原始文档版本号是否与当前发布版不完全一致（含 `0.1.0` 早期整数标记 `3` 与不受支持版本）。 */
  readonly versionIncompatible: boolean
  /** 原始文档版本是否不在已发布兼容范围内（为 `true` 时编解码器直接拒绝加载）。 */
  readonly unsupportedVersion: boolean
  /** 是否对原始文档执行了实质性规整（如版本号从 `3` 升级为 `'0.1.0'`、补齐新增可选默认参数）。 */
  readonly converted: boolean
  /** 执行过的规整步骤说明列表。 */
  readonly notes: readonly string[]
}

/** 将文档版本号格式化为面向用户的统一显示标签（如 `v0.1.0`、`v3`）。 */
export function formatVersionLabel(version: RawDocumentVersion): string {
  if (typeof version === 'string' && version.trim()) {
    const clean = version.trim()
    return clean.startsWith('v') || clean.startsWith('V') ? clean : `v${clean}`
  }
  if (typeof version === 'number' && Number.isFinite(version)) {
    return `v${version}`
  }
  return '未知/未标记'
}

/** 判断原始版本号是否属于当前受支持的已发布版本（`'0.2.0'`、`'0.1.0'` 或初版整数标记 `3`）。 */
export function isSupportedReleaseVersion(
  rawVersion: unknown,
): rawVersion is DocumentSchemaVersion | '0.1.0' | 3 {
  return (
    rawVersion === DOCUMENT_SCHEMA_VERSION ||
    rawVersion === LEGACY_010_VERSION ||
    rawVersion === INITIAL_RELEASE_LEGACY_INT_VERSION
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseRawVersion(raw: unknown): RawDocumentVersion {
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw
  return null
}

/**
 * 为已识别节点补齐新发布版新增的可选默认参数（仅当字段为 `undefined` 且签名声明了默认值时补齐）。
 * 绝不覆写已存在但类型/值非法的参数，确保非法数据仍会被严格校验拦截。
 */
function fillMissingDefaultParams(rawNodes: readonly unknown[]): boolean {
  let filled = false
  for (const raw of rawNodes) {
    if (!isRecord(raw) || typeof raw.kind !== 'string' || !isKind(raw.kind)) continue
    if (raw.signature !== undefined && (typeof raw.signature !== 'string' || !hasSignature(raw.kind, raw.signature))) {
      continue
    }
    if (!isRecord(raw.params)) continue
    const sig = signatureOf(raw.kind, raw.signature)
    for (const p of sig.params) {
      if (raw.params[p.key] === undefined && sig.defaults[p.key] !== undefined) {
        const defVal = sig.defaults[p.key]
        raw.params[p.key] = Array.isArray(defVal) ? [...defVal] : defVal
        filled = true
      }
    }
  }
  return filled
}

/** 构造用于缺失默认参数补齐的临时聚合接口定义（仅提取结构合法的聚合条目）。 */
function collectWellFormedAggregatesForParamFill(rawAggregates: unknown): AggregateNodeDef[] {
  if (!Array.isArray(rawAggregates)) return []
  const out: AggregateNodeDef[] = []
  for (const item of rawAggregates) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string') continue
    if (!Array.isArray(item.inputs) || !Array.isArray(item.outputs) || !isRecord(item.graph)) continue
    const inputsValid = item.inputs.every(
      p => isRecord(p) && typeof p.key === 'string' && p.key && isAggregatePortMathType(p.type),
    )
    const outputsValid =
      item.outputs.length > 0 &&
      item.outputs.every(p => isRecord(p) && typeof p.key === 'string' && p.key && isAggregatePortMathType(p.type))
    if (!inputsValid || !outputsValid) continue
    out.push({
      id: item.id,
      name: item.name,
      inputs: item.inputs as AggregatePortDef[],
      outputs: item.outputs as AggregatePortDef[],
      graph: { nodes: [], edges: [] },
    })
  }
  return out
}

/** 对已发布版本的聚合节点定义数组执行原地安全规整（端口预览源规整与缺失可选默认参数补齐）。 */
export function normalizeRawAggregates(rawAggregates: unknown): { converted: boolean; notes: string[] } {
  const notes: string[] = []
  if (!Array.isArray(rawAggregates)) return { converted: false, notes }

  let converted = false
  for (const item of rawAggregates) {
    if (!isRecord(item)) continue
    if (Array.isArray(item.inputs)) {
      for (const port of item.inputs) {
        if (!isRecord(port) || !isAggregatePortMathType(port.type) || port.previewSource === undefined) continue
        const norm = normalizePreviewSource(port.previewSource, port.type)
        const nextVal = norm === 'default' ? undefined : norm
        if (nextVal !== port.previewSource) {
          if (nextVal === undefined) delete port.previewSource
          else port.previewSource = nextVal
          converted = true
        }
      }
    }
  }

  const scopeAggs = collectWellFormedAggregatesForParamFill(rawAggregates)
  if (scopeAggs.length > 0) {
    withIsolatedAggregates(scopeAggs, () => {
      for (const item of rawAggregates) {
        if (!isRecord(item) || !isRecord(item.graph) || !Array.isArray(item.graph.nodes)) continue
        const subNodes = item.graph.nodes as unknown[]
        const scopeDef = scopeAggs.find(a => a.id === item.id)
        const filled = scopeDef
          ? withAggregateInterface(scopeDef, () => fillMissingDefaultParams(subNodes))
          : fillMissingDefaultParams(subNodes)
        if (filled) converted = true
      }
    })
  }

  return { converted, notes }
}

/**
 * 同步已绑定 `uniform`/`attribute` 节点的 `signature` 与其目标材质定义类型保持一致
 * （仅修正已知定义下的冗余或失步签名，无效 `refId` 保留原样交由校验器拦截）。
 */
function alignMaterialRefSignatures(
  rawNodes: readonly unknown[],
  uniforms: readonly MaterialUniformDef[] | undefined,
  attributes: readonly MaterialAttributeDef[] | undefined,
): boolean {
  let changed = false
  const uniformPrimarySig = definitionOf('uniform').defaultSignature.id
  const attributePrimarySig = definitionOf('attribute').defaultSignature.id

  for (const rawNode of rawNodes) {
    if (!isRecord(rawNode) || !isRecord(rawNode.params)) continue
    const refId = typeof rawNode.params.refId === 'string' ? rawNode.params.refId : ''
    if (!refId) continue

    if (rawNode.kind === 'uniform') {
      const bound = resolveUniformDef(refId, uniforms)
      if (!bound) continue
      const targetSig = bound.type === uniformPrimarySig ? undefined : bound.type
      if (rawNode.signature !== targetSig) {
        if (targetSig === undefined) delete rawNode.signature
        else rawNode.signature = targetSig
        changed = true
      }
    } else if (rawNode.kind === 'attribute') {
      const bound = resolveAttributeDef(refId, attributes)
      if (!bound) continue
      const targetSig = bound.type === attributePrimarySig ? undefined : bound.type
      if (rawNode.signature !== targetSig) {
        if (targetSig === undefined) delete rawNode.signature
        else rawNode.signature = targetSig
        changed = true
      }
    }
  }
  return changed
}

/**
 * 检测文档发布版本号并对受支持发布版（当前 `0.1.0` 及 `0.1.0` 初版整数标记 `3`）执行原地安全规整。
 * 不受支持的版本不会执行破坏性猜测转换，直接返回 `unsupportedVersion: true`。
 */
export function migrateRawDocument(value: unknown): DocumentConversionInfo {
  const notes: string[] = []
  if (!isRecord(value)) {
    return {
      sourceVersion: null,
      targetVersion: DOCUMENT_SCHEMA_VERSION,
      versionIncompatible: true,
      unsupportedVersion: true,
      converted: false,
      notes,
    }
  }

  const rawVersion = value.version
  const sourceVersion = parseRawVersion(rawVersion)
  const supported = isSupportedReleaseVersion(rawVersion)
  const versionIncompatible = rawVersion !== DOCUMENT_SCHEMA_VERSION

  if (!supported) {
    return {
      sourceVersion,
      targetVersion: DOCUMENT_SCHEMA_VERSION,
      versionIncompatible: true,
      unsupportedVersion: true,
      converted: false,
      notes,
    }
  }

  let converted = false
  if (rawVersion === LEGACY_010_VERSION) {
    value.version = DOCUMENT_SCHEMA_VERSION
    converted = true
    notes.push(`已自动更新文档版本（v${LEGACY_010_VERSION} → v${DOCUMENT_SCHEMA_VERSION}）`)
  } else if (rawVersion === INITIAL_RELEASE_LEGACY_INT_VERSION) {
    value.version = DOCUMENT_SCHEMA_VERSION
    converted = true
    notes.push(`已自动更新早期数字版本（v3 → v${DOCUMENT_SCHEMA_VERSION}）`)
  }

  // 清理已下线或未知的内置案例 preset 引用，避免仅因案例目录调整导致存档无法打开
  if (typeof value.preset === 'string' && !isShowcaseId(value.preset)) {
    const obsoletePreset = value.preset
    delete value.preset
    converted = true
    notes.push(`已移除未知预设引用「${obsoletePreset}」`)
  }

  // 规整内嵌自定义聚合节点定义与子图
  if ('aggregates' in value && value.aggregates !== undefined) {
    const aggRes = normalizeRawAggregates(value.aggregates)
    if (aggRes.converted) {
      converted = true
      notes.push(...aggRes.notes)
    }
  }

  if (isRecord(value.graph) && Array.isArray(value.graph.nodes)) {
    const scopeAggs = collectWellFormedAggregatesForParamFill(value.aggregates)
    const rawNodes = value.graph.nodes as unknown[]
    withIsolatedAggregates(scopeAggs, () => {
      if (fillMissingDefaultParams(rawNodes)) {
        converted = true
      }
    })
    const uniforms = Array.isArray(value.uniforms) ? (value.uniforms as MaterialUniformDef[]) : undefined
    const attributes = Array.isArray(value.attributes) ? (value.attributes as MaterialAttributeDef[]) : undefined
    if (alignMaterialRefSignatures(rawNodes, uniforms, attributes)) {
      converted = true
    }
  }

  return {
    sourceVersion,
    targetVersion: DOCUMENT_SCHEMA_VERSION,
    versionIncompatible,
    unsupportedVersion: false,
    converted,
    notes,
  }
}
