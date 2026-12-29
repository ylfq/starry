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
  BUILTIN_UNIFORM_NAMES,
  DEFAULT_TEXTURE_COLOR_SPACE,
  DEFAULT_TEXTURE_UNIFORM_ASSET,
  DEFAULT_TEXTURE_WRAP,
  definitionOf,
  hasSignature,
  isAggregatePortMathType,
  isKind,
  isTextureColorSpace,
  isTextureWrapMode,
  normalizePreviewSource,
  signatureOf,
  uniqueMaterialDefName,
  withAggregateInterface,
  withIsolatedAggregates,
  type AggregateNodeDef,
  type AggregatePortDef,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type TextureColorSpace,
  type TextureWrapMode,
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

const BUILTIN_UNIFORM_TARGET_MAP: Readonly<Record<string, { readonly kind: string; readonly output: string }>> = {
  'builtin:uni:time': { kind: 'time', output: 'time' },
  'builtin:uni:deltaTime': { kind: 'time', output: 'deltaTime' },
  'builtin:uni:frameId': { kind: 'time', output: 'frameId' },
  'builtin:uni:screenSize': { kind: 'viewportInfo', output: 'size' },
  'builtin:uni:screenDPR': { kind: 'viewportInfo', output: 'dpr' },
  'builtin:uni:viewport': { kind: 'viewportInfo', output: 'rect' },
  'builtin:uni:cameraPosition': { kind: 'cameraInfo', output: 'position' },
  'builtin:uni:cameraViewMatrix': { kind: 'cameraInfo', output: 'viewMatrix' },
  'builtin:uni:cameraProjectionMatrix': { kind: 'cameraInfo', output: 'projectionMatrix' },
  'builtin:uni:cameraProjectionMatrixInverse': { kind: 'cameraInfo', output: 'projectionInverse' },
  'builtin:uni:cameraWorldMatrix': { kind: 'cameraInfo', output: 'worldMatrix' },
  'builtin:uni:cameraNormalMatrix': { kind: 'cameraInfo', output: 'normalMatrix' },
  'builtin:uni:cameraNear': { kind: 'cameraInfo', output: 'near' },
  'builtin:uni:cameraFar': { kind: 'cameraInfo', output: 'far' },
  'builtin:uni:modelPosition': { kind: 'modelInfo', output: 'position' },
  'builtin:uni:modelScale': { kind: 'modelInfo', output: 'scale' },
  'builtin:uni:modelDirection': { kind: 'modelInfo', output: 'direction' },
  'builtin:uni:modelViewPosition': { kind: 'modelInfo', output: 'viewPosition' },
  'builtin:uni:modelRadius': { kind: 'modelInfo', output: 'radius' },
  'builtin:uni:modelWorldMatrix': { kind: 'modelInfo', output: 'worldMatrix' },
  'builtin:uni:modelWorldMatrixInverse': { kind: 'modelInfo', output: 'worldMatrixInverse' },
  'builtin:uni:modelViewMatrix': { kind: 'modelInfo', output: 'viewMatrix' },
  'builtin:uni:modelNormalMatrix': { kind: 'modelInfo', output: 'normalMatrix' },
}

const BUILTIN_ATTRIBUTE_TARGET_MAP: Readonly<Record<string, { readonly kind: string; readonly output: string }>> = {
  'builtin:attr:position': { kind: 'geometry', output: 'position' },
  'builtin:attr:normal': { kind: 'geometry', output: 'normal' },
  'builtin:attr:uv': { kind: 'uv', output: 'uv0' },
  'builtin:attr:uv1': { kind: 'uv', output: 'uv1' },
  'builtin:attr:uv2': { kind: 'uv', output: 'uv2' },
  'builtin:attr:uv3': { kind: 'uv', output: 'uv3' },
  'builtin:attr:color': { kind: 'geometry', output: 'vertexColor' },
  'builtin:attr:skinIndex': { kind: 'geometry', output: 'skinIndex' },
  'builtin:attr:skinWeight': { kind: 'geometry', output: 'skinWeight' },
}

const LEGACY_SPACE_TRANSFORM_MAP: Readonly<Record<string, { readonly fromSpace: string; readonly toSpace: string }>> = {
  localToWorld: { fromSpace: 'local', toSpace: 'world' },
  worldToLocal: { fromSpace: 'world', toSpace: 'local' },
  localToView: { fromSpace: 'local', toSpace: 'view' },
  worldToView: { fromSpace: 'world', toSpace: 'view' },
  viewToWorld: { fromSpace: 'view', toSpace: 'world' },
}

function allocMigratedNodeId(usedIds: Set<string>, base: string): string {
  let candidate = base
  let seq = 1
  while (usedIds.has(candidate)) {
    candidate = `${base}_${seq++}`
  }
  usedIds.add(candidate)
  return candidate
}

/**
 * 将历史节点图中的旧节点无损迁移到当前节点体系：
 * - `value` → `wgsl.value`（默认标量 `f32`，同步调整连入 `value` 的输入端口为 `a`）；
 * - `uniform(builtin:uni:*)` → `time` / `viewportInfo` / `cameraInfo` / `modelInfo`；
 * - `attribute(builtin:attr:*)` → `geometry` / `uv`（`builtin:attr:tangent` 自动补齐 `vec4` 合成链路）；
 * - 旧 `time`（含 `speed`/`offset` 或无 `output` 连线）→ 纯输出 `time`（必要时下游自动插入乘法/乘加节点）；
 * - 旧 `position` / `normal` / `tangent` / `frontFacing` / `vertexColor` / `vertexIndex` → `geometry`；
 * - 旧 5 个空间变换节点（`localToWorld` 等）→ 统一 `spaceTransform` 节点。
 */
function migrateLegacyGraphNodes(
  rawNodes: unknown[],
  rawEdges: unknown[],
  isMainGraph: boolean,
): { converted: boolean; notes: string[] } {
  const notes: string[] = []
  let migratedBuiltinUni = 0
  let migratedLegacyTexUniform = 0
  let migratedBuiltinAttr = 0
  let migratedTime = 0
  let migratedGeo = 0
  let migratedSpace = 0
  let migratedValue = 0

  const usedIds = new Set<string>()
  for (const raw of rawNodes) {
    if (isRecord(raw) && typeof raw.id === 'string' && raw.id) usedIds.add(raw.id)
  }

  const insertedNodes: Record<string, unknown>[] = []
  const insertedEdges: Record<string, unknown>[] = []
  const edgeRecords = rawEdges.filter(isRecord)

  for (const rawNode of rawNodes) {
    if (!isRecord(rawNode) || typeof rawNode.kind !== 'string') continue
    const nodeId = typeof rawNode.id === 'string' ? rawNode.id : ''
    const params = isRecord(rawNode.params) ? rawNode.params : {}
    const x = typeof rawNode.x === 'number' && Number.isFinite(rawNode.x) ? rawNode.x : 0
    const y = typeof rawNode.y === 'number' && Number.isFinite(rawNode.y) ? rawNode.y : 0

    // 1. 旧 `value` 节点 → 统一多态常量 `wgsl.value`（默认 f32 标量）
    if (rawNode.kind === 'value') {
      const val = typeof params.value === 'number' && Number.isFinite(params.value) ? params.value : 0.5
      rawNode.kind = 'wgsl.value'
      rawNode.params = { a: val }
      delete rawNode.signature
      delete rawNode.overloadParams
      if (nodeId) {
        for (const e of edgeRecords) {
          if (e.to === nodeId && e.input === 'value') e.input = 'a'
        }
      }
      migratedValue++
      continue
    }

    if (!isMainGraph) continue

    // 2. 旧 `uniform` 引用内置 `builtin:uni:*` → 对应具名纯输出节点；旧含采样职责的 `uniform(texture2d)` → 拆分为纯输出 `uniform` + `sampleTexture`
    if (rawNode.kind === 'uniform') {
      const refId = typeof params.refId === 'string' ? params.refId : ''
      const target = refId ? BUILTIN_UNIFORM_TARGET_MAP[refId] : undefined
      if (target) {
        rawNode.kind = target.kind
        rawNode.params = {}
        delete rawNode.signature
        delete rawNode.overloadParams
        if (nodeId) {
          for (const e of edgeRecords) {
            if (e.from === nodeId && (e.output === undefined || e.output === '')) {
              e.output = target.output
            }
          }
        }
        migratedBuiltinUni++
        continue
      }

      const isLegacyTextureSampler =
        rawNode.signature === 'texture2d' &&
        ('triplanar' in params ||
          (nodeId !== '' && edgeRecords.some(e => e.to === nodeId)) ||
          (nodeId !== '' && edgeRecords.some(e => e.from === nodeId && (e.output === 'color' || e.output === 'alpha'))))
      if (isLegacyTextureSampler && nodeId) {
        const triplanar = Boolean(params.triplanar)
        const texNodeId = allocMigratedNodeId(usedIds, `${nodeId}_tex`)
        insertedNodes.push({
          id: texNodeId,
          kind: 'uniform',
          signature: 'texture2d',
          x: x - 240,
          y,
          params: { refId },
        })
        rawNode.kind = 'sampleTexture'
        rawNode.params = { mode: triplanar ? 'triplanar' : 'sample', lod: 0, bias: 0 }
        delete rawNode.signature
        delete rawNode.overloadParams
        insertedEdges.push({ from: texNodeId, to: nodeId, input: 'texture' })
        migratedLegacyTexUniform++
      }
      continue
    }

    // 2b. 旧版 `sampleTexture`（使用 `projection: 'uv' | 'triplanar'`）→ 新版多态 `sampleTexture`（`mode: 'sample' | 'triplanar'`）
    if (rawNode.kind === 'sampleTexture' && 'projection' in params) {
      const legacyProj = params.projection
      delete params.projection
      if (params.mode === undefined) {
        params.mode = legacyProj === 'triplanar' ? 'triplanar' : 'sample'
      }
      migratedLegacyTexUniform++
      continue
    }

    // 3. 旧 `attribute` 引用内置 `builtin:attr:*` → `geometry` / `uv`
    if (rawNode.kind === 'attribute') {
      const refId = typeof params.refId === 'string' ? params.refId : ''
      if (refId === 'builtin:attr:tangent') {
        rawNode.kind = 'geometry'
        rawNode.params = {}
        delete rawNode.signature
        delete rawNode.overloadParams
        const outgoing = nodeId ? edgeRecords.filter(e => e.from === nodeId) : []
        if (nodeId && outgoing.length > 0) {
          const splitId = allocMigratedNodeId(usedIds, `${nodeId}_tsplit`)
          const combId = allocMigratedNodeId(usedIds, `${nodeId}_tvec4`)
          const splitSig = signatureOf('split', 'color')
          const combSig = signatureOf('combine', 'vec4')
          const splitInKey = splitSig.inputs[0]?.key ?? 'a'
          const combKeys = combSig.inputs.map(inp => inp.key)
          insertedNodes.push(
            {
              id: splitId,
              kind: 'split',
              signature: 'color',
              x: x + 220,
              y,
              params: { ...splitSig.defaults },
            },
            {
              id: combId,
              kind: 'combine',
              signature: 'vec4',
              x: x + 440,
              y,
              params: { ...combSig.defaults },
            },
          )
          insertedEdges.push(
            { from: nodeId, output: 'tangent', to: splitId, input: splitInKey },
            { from: splitId, output: 'x', to: combId, input: combKeys[0] ?? 'x' },
            { from: splitId, output: 'y', to: combId, input: combKeys[1] ?? 'y' },
            { from: splitId, output: 'z', to: combId, input: combKeys[2] ?? 'z' },
            { from: nodeId, output: 'tangentSign', to: combId, input: combKeys[3] ?? 'w' },
          )
          for (const e of outgoing) {
            e.from = combId
            delete e.output
          }
        }
        migratedBuiltinAttr++
        continue
      }
      const target = refId ? BUILTIN_ATTRIBUTE_TARGET_MAP[refId] : undefined
      if (target) {
        rawNode.kind = target.kind
        rawNode.params = {}
        delete rawNode.signature
        delete rawNode.overloadParams
        if (nodeId) {
          for (const e of edgeRecords) {
            if (e.from === nodeId && (e.output === undefined || e.output === '')) {
              e.output = target.output
            }
          }
        }
        migratedBuiltinAttr++
      }
      continue
    }

    // 4. 旧 `time`（含 speed/offset 参数或未标注 output 通道）→ 纯输出 `time`
    if (rawNode.kind === 'time') {
      const hasLegacyParams = 'speed' in params || 'offset' in params
      const outgoing = nodeId ? edgeRecords.filter(e => e.from === nodeId) : []
      const hasUntypedOut = outgoing.some(e => e.output === undefined || e.output === '')
      if (hasLegacyParams || hasUntypedOut) {
        const speed = typeof params.speed === 'number' && Number.isFinite(params.speed) ? params.speed : 1
        const offset = typeof params.offset === 'number' && Number.isFinite(params.offset) ? params.offset : 0
        rawNode.params = {}
        delete rawNode.signature
        delete rawNode.overloadParams

        const speedEdge = nodeId ? edgeRecords.find(e => e.to === nodeId && e.input === 'speed') : undefined
        const offsetEdge = nodeId ? edgeRecords.find(e => e.to === nodeId && e.input === 'offset') : undefined
        const needsOffset = Boolean(offsetEdge) || offset !== 0
        const needsSpeed = Boolean(speedEdge) || speed !== 1

        if (nodeId && (needsOffset || needsSpeed)) {
          const modId = allocMigratedNodeId(usedIds, `${nodeId}_mod`)
          if (needsOffset) {
            insertedNodes.push({
              id: modId,
              kind: 'wgsl.fma',
              x: x + 220,
              y,
              params: { a: 1, b: speed, c: offset },
            })
            if (speedEdge) {
              speedEdge.to = modId
              speedEdge.input = 'b'
            }
            if (offsetEdge) {
              offsetEdge.to = modId
              offsetEdge.input = 'c'
            }
          } else {
            insertedNodes.push({
              id: modId,
              kind: 'product',
              x: x + 220,
              y,
              params: { a: 1, b: speed },
            })
            if (speedEdge) {
              speedEdge.to = modId
              speedEdge.input = 'b'
            }
          }
          for (const e of outgoing) {
            if (e.output === undefined || e.output === '' || e.output === 'time') {
              e.from = modId
              delete e.output
            }
          }
          insertedEdges.push({ from: nodeId, output: 'time', to: modId, input: 'a' })
        } else {
          for (const e of outgoing) {
            if (e.output === undefined || e.output === '') {
              e.output = 'time'
            }
          }
        }
        migratedTime++
      }
      continue
    }

    // 5. 旧 6 个几何碎片节点 → 聚合纯输出节点 `geometry`
    if (
      rawNode.kind === 'position' ||
      rawNode.kind === 'normal' ||
      rawNode.kind === 'frontFacing' ||
      rawNode.kind === 'tangent' ||
      rawNode.kind === 'vertexColor' ||
      rawNode.kind === 'vertexIndex'
    ) {
      const oldKind = rawNode.kind
      rawNode.kind = 'geometry'
      rawNode.params = {}
      delete rawNode.signature
      delete rawNode.overloadParams
      if (nodeId) {
        for (const e of edgeRecords) {
          if (e.from !== nodeId) continue
          const outKey = typeof e.output === 'string' ? e.output : ''
          if (oldKind === 'position') e.output = 'position'
          else if (oldKind === 'normal') e.output = 'normal'
          else if (oldKind === 'frontFacing') e.output = 'frontFacing'
          else if (oldKind === 'tangent') {
            e.output = outKey === 'bitangent' ? 'bitangent' : outKey === 'sign' ? 'tangentSign' : 'tangent'
          } else if (oldKind === 'vertexColor') {
            e.output = outKey === 'alpha' ? 'vertexAlpha' : 'vertexColor'
          } else if (oldKind === 'vertexIndex') {
            e.output = outKey === 'instance' ? 'instanceIndex' : 'vertexIndex'
          }
        }
      }
      migratedGeo++
      continue
    }

    // 6. 旧 5 个空间变换节点 → 统一 `spaceTransform` 节点
    const spaceSpec = LEGACY_SPACE_TRANSFORM_MAP[rawNode.kind]
    if (spaceSpec) {
      const mode = params.mode === 'normal' || params.mode === 'direction' ? params.mode : 'point'
      rawNode.kind = 'spaceTransform'
      rawNode.params = {
        fromSpace: spaceSpec.fromSpace,
        toSpace: spaceSpec.toSpace,
        mode,
      }
      delete rawNode.signature
      delete rawNode.overloadParams
      migratedSpace++
    }
  }

  if (insertedNodes.length > 0) rawNodes.push(...insertedNodes)
  if (insertedEdges.length > 0) rawEdges.push(...insertedEdges)

  if (migratedBuiltinUni > 0) {
    notes.push(`已将 ${migratedBuiltinUni} 个内置 Uniform 引用节点迁移为对应具名纯输出节点`)
  }
  if (migratedLegacyTexUniform > 0) {
    notes.push(`已将 ${migratedLegacyTexUniform} 个旧版贴图采样「自定义输入」拆分为纯输出纹理「自定义输入」+「纹理采样」节点`)
  }
  if (migratedBuiltinAttr > 0) {
    notes.push(`已将 ${migratedBuiltinAttr} 个内置几何属性引用节点迁移为「网格几何 / UV 坐标」节点`)
  }
  if (migratedTime > 0) {
    notes.push(`已将 ${migratedTime} 个旧版「时间」节点迁移为纯输出时钟节点`)
  }
  if (migratedGeo > 0) {
    notes.push(`已将 ${migratedGeo} 个旧版几何输入节点聚合迁移为「网格几何」节点`)
  }
  if (migratedSpace > 0) {
    notes.push(`已将 ${migratedSpace} 个旧版空间转换节点迁移为统一「空间变换」节点`)
  }
  if (migratedValue > 0) {
    notes.push(`已将 ${migratedValue} 个旧版「数值」节点迁移为多态「常量」节点`)
  }

  return {
    converted:
      migratedBuiltinUni +
        migratedLegacyTexUniform +
        migratedBuiltinAttr +
        migratedTime +
        migratedGeo +
        migratedSpace +
        migratedValue >
      0,
    notes,
  }
}

/** 对已发布版本的聚合节点定义数组执行原地安全规整（端口预览源规整、旧 `value` 节点迁移与缺失可选默认参数补齐）。 */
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
    if (isRecord(item.graph) && Array.isArray(item.graph.nodes) && Array.isArray(item.graph.edges)) {
      const subMig = migrateLegacyGraphNodes(item.graph.nodes as unknown[], item.graph.edges as unknown[], false)
      if (subMig.converted) {
        converted = true
        notes.push(...subMig.notes)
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
 * 将历史版本中已下线的 `imageTexture` 节点无损迁移为材质级 `texture2d` 自定义输入（纯输出）+ `sampleTexture` 纹理采样节点，
 * 完整保留资产引用、色彩空间、边缘包裹模式、三平面投射开关以及所有上下游连线（`coord` / `color` / `alpha`）。
 */
function migrateLegacyImageTextureNodes(
  value: Record<string, unknown>,
  rawNodes: unknown[],
  rawEdges: unknown[],
): number {
  let migrated = 0
  let uniformsList: MaterialUniformDef[] | null = Array.isArray(value.uniforms)
    ? (value.uniforms as MaterialUniformDef[])
    : null
  const usedIds = new Set<string>((uniformsList ?? []).map(u => (isRecord(u) && typeof u.id === 'string' ? u.id : '')))
  const usedNames = new Set<string>([
    ...BUILTIN_UNIFORM_NAMES,
    ...(uniformsList ?? []).map(u => (isRecord(u) && typeof u.name === 'string' ? u.name : '')).filter(Boolean),
  ])
  const usedNodeIds = new Set<string>()
  for (const n of rawNodes) {
    if (isRecord(n) && typeof n.id === 'string' && n.id) usedNodeIds.add(n.id)
  }
  const insertedNodes: Record<string, unknown>[] = []
  const insertedEdges: Record<string, unknown>[] = []

  for (const rawNode of rawNodes) {
    if (!isRecord(rawNode) || rawNode.kind !== 'imageTexture') continue
    const nodeId = typeof rawNode.id === 'string' ? rawNode.id : ''
    const params = isRecord(rawNode.params) ? rawNode.params : {}
    const x = typeof rawNode.x === 'number' && Number.isFinite(rawNode.x) ? rawNode.x : 0
    const y = typeof rawNode.y === 'number' && Number.isFinite(rawNode.y) ? rawNode.y : 0
    const assetId =
      typeof params.asset === 'string' && params.asset.trim()
        ? params.asset.trim()
        : DEFAULT_TEXTURE_UNIFORM_ASSET
    const colorSpace: TextureColorSpace = isTextureColorSpace(params.colorSpace)
      ? params.colorSpace
      : DEFAULT_TEXTURE_COLOR_SPACE
    const wrap: TextureWrapMode = isTextureWrapMode(params.wrap) ? params.wrap : DEFAULT_TEXTURE_WRAP
    const triplanar = Boolean(params.triplanar)

    if (!uniformsList) {
      uniformsList = []
      value.uniforms = uniformsList
    }
    let targetDef = uniformsList.find(
      u =>
        isRecord(u) &&
        u.type === 'texture2d' &&
        u.value === assetId &&
        (u.colorSpace ?? DEFAULT_TEXTURE_COLOR_SPACE) === colorSpace &&
        (u.wrap ?? DEFAULT_TEXTURE_WRAP) === wrap,
    )
    if (!targetDef) {
      let seq = uniformsList.length + 1
      let uniId = `u_tex_${seq}`
      while (usedIds.has(uniId)) {
        seq++
        uniId = `u_tex_${seq}`
      }
      usedIds.add(uniId)
      const uniName = uniqueMaterialDefName(`uTex${seq}`, 'uTex', usedNames)
      usedNames.add(uniName)
      targetDef = {
        id: uniId,
        name: uniName,
        type: 'texture2d',
        value: assetId,
        colorSpace,
        wrap,
      }
      uniformsList.push(targetDef)
    }

    if (nodeId) {
      const texNodeId = allocMigratedNodeId(usedNodeIds, `${nodeId}_tex`)
      insertedNodes.push({
        id: texNodeId,
        kind: 'uniform',
        signature: 'texture2d',
        x: x - 240,
        y,
        params: { refId: targetDef.id },
      })
      insertedEdges.push({ from: texNodeId, to: nodeId, input: 'texture' })
    }

    rawNode.kind = 'sampleTexture'
    rawNode.params = { mode: triplanar ? 'triplanar' : 'sample', lod: 0, bias: 0 }
    delete rawNode.signature
    delete rawNode.overloadParams
    migrated++
  }

  if (insertedNodes.length > 0) rawNodes.push(...insertedNodes)
  if (insertedEdges.length > 0) rawEdges.push(...insertedEdges)
  return migrated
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
      const bound = uniforms?.find(u => u.id === refId)
      if (!bound) continue
      const targetSig = bound.type === uniformPrimarySig ? undefined : bound.type
      if (rawNode.signature !== targetSig) {
        if (targetSig === undefined) delete rawNode.signature
        else rawNode.signature = targetSig
        changed = true
      }
    } else if (rawNode.kind === 'attribute') {
      const bound = attributes?.find(a => a.id === refId)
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
    const rawEdges = Array.isArray(value.graph.edges) ? (value.graph.edges as unknown[]) : []
    const migratedTexCount = migrateLegacyImageTextureNodes(value, rawNodes, rawEdges)
    if (migratedTexCount > 0) {
      converted = true
      notes.push(`已将 ${migratedTexCount} 个旧版「图像贴图」节点自动迁移为二维纹理「自定义输入」+「纹理采样」节点`)
    }
    const legacyNodeRes = migrateLegacyGraphNodes(rawNodes, rawEdges, true)
    if (legacyNodeRes.converted) {
      converted = true
      notes.push(...legacyNodeRes.notes)
    }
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
