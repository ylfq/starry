/**
 * 繁星（Starry）文档、自定义聚合节点与逐节点严格检查模块（纯只读、零副作用）。
 * 在完全隔离的聚合作用域（`withIsolatedAggregates`）内对主着色器图与全部内嵌自定义节点子图执行完整性检查：
 * - 逐节点检查：唯一标识、节点类型受支持性、坐标、签名、参数类型/范围、未知参数键及重载参数覆盖；
 * - 跨引用完整性：`uniform` / `attribute` / `imageTexture` / `aggregateInput` 的定义存在性与类型匹配；
 * - 拓扑与类型系统：无环嵌套 DAG、纯运算白名单、输出端点唯一性、连线格式及全图 WGSL 类型求解。
 */

import {
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  FRAME_TEXT_MAX_LEN,
  FRAME_TITLE_MAX_LEN,
} from '@starry/node-canvas'
import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  definitionOf,
  hasSignature,
  isAggregateAnchorKind,
  isAggregatePortMathType,
  isAllowedInAggregate,
  isAttributeMathType,
  isKind,
  isTextureColorSpace,
  isTextureFilterMode,
  isTextureUniformType,
  isTextureWrapMode,
  isUniformMathType,
  isValidParamValue,
  nodeSignature,
  normalizePreviewSource,
  resolveGraphDetailed,
  sanitizeAggregatePortKey,
  sanitizeShaderIdent,
  signatureOf,
  validateAggregateDag,
  withAggregateInterface,
  withIsolatedAggregates,
  type AggregateNodeDef,
  type AggregatePortDef,
  type Edge,
  type GNode,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
} from '../../graph'
import { ALL_BUILTIN_TEXTURE_ASSETS, builtinTextureAssetsFor, type TextureAssetRecord } from '../../gpu/types'
import { isScalarType, laneCount, validLane, type MathType } from '../../math'
import { isShowcaseId } from '../../showcase'
import {
  MAX_AGGREGATE_PORTS,
  MAX_AGGREGATES,
  MAX_DOCUMENT_ASSETS,
  MAX_IMAGE_DATA_URL_CHARS,
  MAX_MATERIAL_DEFS,
} from './DocumentLimits'

/** 结构与节点检查结果：通过或携带精确定位到节点/字段的中文失败原因。 */
export type ValidationResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** 逐节点校验上下文（传递当前作用域标签、唯一 ID 集合及可供交叉校验的文档级定义）。 */
export interface NodeValidationContext {
  readonly scopeLabel: string
  readonly seenIds: Set<string>
  readonly uniforms?: readonly MaterialUniformDef[] | undefined
  readonly attributes?: readonly MaterialAttributeDef[] | undefined
  readonly assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
  readonly aggregateInputs?: ReadonlyMap<string, AggregatePortDef> | undefined
}

const FORBIDDEN_IDENT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const BUILTIN_TEXTURE_ID_SET = new Set<string>(ALL_BUILTIN_TEXTURE_ASSETS.map(item => item.id))
const VALID_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|avif);base64,[A-Za-z0-9+/=\s]+$/i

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

/** 校验 `Uniform`/`Attribute` 定义列表共享的数组上限、唯一 ID 与唯一合法标识符约束。 */
function validateMaterialDefListStrict(
  value: unknown,
  label: string,
  checkEntry: (item: Record<string, unknown>, name: string) => ValidationResult,
): ValidationResult {
  if (!Array.isArray(value) || value.length > MAX_MATERIAL_DEFS) {
    return { ok: false, reason: `材质 ${label} 列表格式无效或超过 ${MAX_MATERIAL_DEFS} 项上限` }
  }
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return { ok: false, reason: `存在格式无效的材质 ${label} 定义` }
    if (
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.length > 64 ||
      FORBIDDEN_IDENT_KEYS.has(item.id) ||
      ids.has(item.id)
    ) {
      return { ok: false, reason: `材质 ${label} 标识「${String(item.id)}」无效或重复` }
    }
    if (
      typeof item.name !== 'string' ||
      !item.name ||
      item.name.length > 64 ||
      FORBIDDEN_IDENT_KEYS.has(item.name) ||
      sanitizeShaderIdent(item.name, '') !== item.name ||
      names.has(item.name)
    ) {
      return { ok: false, reason: `材质 ${label} 名称「${String(item.name)}」无效或重复` }
    }
    const entryCheck = checkEntry(item, item.name)
    if (!entryCheck.ok) return entryCheck
    ids.add(item.id)
    names.add(item.name)
  }
  return { ok: true }
}

/**
 * 纯只读逐节点严格校验：
 * 检查节点标识唯一性、类型受支持性、坐标、签名、全部参数值及未知参数键、重载参数覆盖表，
 * 以及 `uniform` / `attribute` / `imageTexture` / `aggregateInput` 的跨引用完整性。
 */
export function validateNodeStrict(value: unknown, ctx: NodeValidationContext): ValidationResult {
  if (!isRecord(value)) {
    return { ok: false, reason: `${ctx.scopeLabel}存在格式损坏的节点对象` }
  }
  if (typeof value.id !== 'string' || !value.id || value.id.length > 128) {
    return { ok: false, reason: `${ctx.scopeLabel}存在无效的节点标识` }
  }
  if (ctx.seenIds.has(value.id)) {
    return { ok: false, reason: `${ctx.scopeLabel}存在重复节点标识「${value.id}」` }
  }
  ctx.seenIds.add(value.id)

  if (typeof value.kind !== 'string' || !isKind(value.kind)) {
    return {
      ok: false,
      reason: `${ctx.scopeLabel}节点「${value.id}」使用了当前版本不支持或缺失定义的节点类型「${String(value.kind)}」`,
    }
  }
  if (typeof value.x !== 'number' || typeof value.y !== 'number' || !Number.isFinite(value.x + value.y)) {
    return { ok: false, reason: `${ctx.scopeLabel}节点「${value.id}」坐标无效` }
  }
  if (value.preview !== undefined && typeof value.preview !== 'boolean') {
    return { ok: false, reason: `${ctx.scopeLabel}节点「${value.id}」预览开关字段无效` }
  }
  if (value.previewShape !== undefined && value.previewShape !== 'plane' && value.previewShape !== 'sphere') {
    return { ok: false, reason: `${ctx.scopeLabel}节点「${value.id}」预览形态字段无效` }
  }
  if (value.signature !== undefined && (typeof value.signature !== 'string' || !hasSignature(value.kind, value.signature))) {
    return {
      ok: false,
      reason: `${ctx.scopeLabel}节点「${value.id}」（${definitionOf(value.kind).label}）签名「${String(value.signature)}」不受支持`,
    }
  }

  const def = definitionOf(value.kind)
  const sig = signatureOf(value.kind, value.signature)
  const params = value.params
  if (!isRecord(params)) {
    return { ok: false, reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）缺少参数表` }
  }

  const allowedParamKeys = new Set<string>()
  for (const p of sig.params) {
    allowedParamKeys.add(p.key)
    if (!isValidParamValue(p, params[p.key])) {
      return {
        ok: false,
        reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）参数「${p.key}」无效或与当前版本不兼容`,
      }
    }
    if (p.type === 'asset') {
      const assetId = String(params[p.key] ?? '')
      if (assetId.startsWith('builtin:')) {
        if (!BUILTIN_TEXTURE_ID_SET.has(assetId)) {
          return {
            ok: false,
            reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）引用了不存在的内置贴图「${assetId}」`,
          }
        }
      } else if (assetId.startsWith('asset:')) {
        if (!ctx.assets || !Object.hasOwn(ctx.assets, assetId)) {
          return {
            ok: false,
            reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）引用了缺失的贴图资产「${assetId}」`,
          }
        }
      } else {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）贴图资源标识「${assetId}」格式无效`,
        }
      }
    }
  }

  for (const key of Object.keys(params)) {
    if (!allowedParamKeys.has(key)) {
      return {
        ok: false,
        reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）包含当前版本不支持的参数「${key}」`,
      }
    }
  }

  if (value.overloadParams !== undefined && !validOverrides(value.kind, sig.id, value.overloadParams)) {
    return {
      ok: false,
      reason: `${ctx.scopeLabel}节点「${value.id}」（${def.label}）的重载参数配置无效`,
    }
  }

  // 节点跨引用完整性校验（仅允许绑定当前材质自定义定义，内置 Uniform/Attribute 均由具名纯输出节点覆盖）
  if (value.kind === 'uniform') {
    const refId = typeof params.refId === 'string' ? params.refId : ''
    if (refId) {
      const bound = ctx.uniforms?.find(u => u.id === refId)
      if (!bound) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义输入节点「${value.id}」引用了不存在的自定义定义「${refId}」`,
        }
      }
      if (bound.type !== sig.id) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义输入节点「${value.id}」签名与定义「${bound.name}」类型不匹配`,
        }
      }
    } else if (sig.id !== 'scalar') {
      return { ok: false, reason: `${ctx.scopeLabel}未绑定的自定义输入节点「${value.id}」签名无效` }
    }
  } else if (value.kind === 'attribute') {
    const refId = typeof params.refId === 'string' ? params.refId : ''
    if (refId) {
      const bound = ctx.attributes?.find(a => a.id === refId)
      if (!bound) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义几何属性节点「${value.id}」引用了不存在的自定义定义「${refId}」`,
        }
      }
      if (bound.type !== sig.output) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义几何属性节点「${value.id}」签名与定义「${bound.name}」类型不匹配`,
        }
      }
    } else if (sig.output !== 'color') {
      return { ok: false, reason: `${ctx.scopeLabel}未绑定的自定义几何属性节点「${value.id}」签名无效` }
    }
  } else if (value.kind === AGGREGATE_INPUT_KIND && ctx.aggregateInputs) {
    const pk = typeof params.portKey === 'string' ? params.portKey : ''
    if (pk) {
      const port = ctx.aggregateInputs.get(pk)
      if (!port) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义输入节点「${value.id}」绑定的端口「${pk}」不存在`,
        }
      }
      if (nodeSignature(value as unknown as GNode).output !== port.type) {
        return {
          ok: false,
          reason: `${ctx.scopeLabel}自定义输入节点「${value.id}」类型与端口「${pk}」不匹配`,
        }
      }
    } else if (nodeSignature(value as unknown as GNode).output !== 'scalar') {
      return { ok: false, reason: `${ctx.scopeLabel}未绑定的自定义输入节点「${value.id}」签名无效` }
    }
  }

  return { ok: true }
}

/** 严格校验可选的画布框架注释数组（字段合法性、唯一 ID、最小尺寸与字符长度上限）。 */
export function validateFramesStrict(value: unknown, scopeLabel = ''): ValidationResult {
  if (!Array.isArray(value)) {
    return { ok: false, reason: `${scopeLabel}框架注释列表格式无效` }
  }
  const seenIds = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      return { ok: false, reason: `${scopeLabel}存在格式损坏的框架注释对象` }
    }
    if (
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.length > 128 ||
      FORBIDDEN_IDENT_KEYS.has(item.id) ||
      seenIds.has(item.id)
    ) {
      return { ok: false, reason: `${scopeLabel}框架注释标识「${String(item.id)}」无效或重复` }
    }
    seenIds.add(item.id)
    if (
      typeof item.x !== 'number' ||
      typeof item.y !== 'number' ||
      typeof item.width !== 'number' ||
      typeof item.height !== 'number' ||
      !Number.isFinite(item.x + item.y + item.width + item.height)
    ) {
      return { ok: false, reason: `${scopeLabel}框架注释「${item.id}」几何坐标或尺寸无效` }
    }
    if (item.width < FRAME_MIN_WIDTH || item.height < FRAME_MIN_HEIGHT) {
      return {
        ok: false,
        reason: `${scopeLabel}框架注释「${item.id}」尺寸小于最小限制（${FRAME_MIN_WIDTH} × ${FRAME_MIN_HEIGHT}）`,
      }
    }
    if (typeof item.title !== 'string' || item.title.length > FRAME_TITLE_MAX_LEN) {
      return { ok: false, reason: `${scopeLabel}框架注释「${item.id}」标题无效或超过 ${FRAME_TITLE_MAX_LEN} 字符` }
    }
    if (typeof item.text !== 'string' || item.text.length > FRAME_TEXT_MAX_LEN) {
      return { ok: false, reason: `${scopeLabel}框架注释「${item.id}」正文无效或超过 ${FRAME_TEXT_MAX_LEN} 字符` }
    }
    if (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color)) {
      return { ok: false, reason: `${scopeLabel}框架注释「${item.id}」颜色格式无效` }
    }
  }
  return { ok: true }
}

/** 校验单条连线对象的端口引用字段类型。 */
export function isValidEdge(value: unknown): value is Edge {
  return (
    isRecord(value) &&
    typeof value.from === 'string' &&
    value.from.length > 0 &&
    typeof value.to === 'string' &&
    value.to.length > 0 &&
    typeof value.input === 'string' &&
    value.input.length > 0 &&
    (value.output === undefined || typeof value.output === 'string')
  )
}

/** 校验材质级预定义 `Uniform` 列表（唯一 ID、唯一合法标识符名称、合法数学或 4 类纹理类型与默认值）。 */
export function validateMaterialUniformsStrict(
  value: unknown,
  assets?: Readonly<Record<string, TextureAssetRecord>>,
): ValidationResult {
  return validateMaterialDefListStrict(value, 'Uniform', (item, name) => {
    if (isTextureUniformType(item.type)) {
      const rawVal = item.value
      if (typeof rawVal !== 'string' || !rawVal) {
        return { ok: false, reason: `材质贴图 Uniform「${name}」缺少有效的贴图资产标识` }
      }
      const isBuiltin = builtinTextureAssetsFor(item.type).some(b => b.id === rawVal)
      const isDocAsset = rawVal.startsWith('asset:') && Boolean(assets && Object.hasOwn(assets, rawVal))
      if (!isBuiltin && !isDocAsset) {
        return { ok: false, reason: `材质贴图 Uniform「${name}」引用了不存在或类型不匹配的贴图资产「${rawVal}」` }
      }
      if (item.colorSpace !== undefined && !isTextureColorSpace(item.colorSpace)) {
        return { ok: false, reason: `材质贴图 Uniform「${name}」色彩空间配置无效` }
      }
      if (item.wrap !== undefined && !isTextureWrapMode(item.wrap)) {
        return { ok: false, reason: `材质贴图 Uniform「${name}」边缘包裹模式配置无效` }
      }
      if (item.filter !== undefined && !isTextureFilterMode(item.filter)) {
        return { ok: false, reason: `材质贴图 Uniform「${name}」过滤模式配置无效` }
      }
      return { ok: true }
    }
    return isUniformMathType(item.type) && isValidMaterialUniformValue(item.type, item.value)
      ? { ok: true }
      : { ok: false, reason: `材质 Uniform「${name}」类型或默认值不受支持` }
  })
}

/** 校验材质级预定义 `Attribute` 列表（唯一 ID、唯一合法标识符名称与合法顶点属性数值类型）。 */
export function validateMaterialAttributesStrict(value: unknown): ValidationResult {
  return validateMaterialDefListStrict(value, 'Attribute', (item, name) =>
    isAttributeMathType(item.type)
      ? { ok: true }
      : { ok: false, reason: `材质 Attribute「${name}」类型「${String(item.type)}」不受支持` },
  )
}

/** 纯只读校验聚合节点端口列表（唯一端口键、合法 WGSL 类型与默认值）。 */
function validateAggregatePortsStrict(value: unknown, isInput: boolean, aggLabel: string): ValidationResult {
  const dirLabel = isInput ? '输入' : '输出'
  if (!Array.isArray(value)) {
    return { ok: false, reason: `自定义节点「${aggLabel}」的${dirLabel}端口列表格式无效` }
  }
  if (isInput ? value.length > MAX_AGGREGATE_PORTS : value.length < 1 || value.length > MAX_AGGREGATE_PORTS) {
    return { ok: false, reason: `自定义节点「${aggLabel}」的${dirLabel}端口数量超出限制` }
  }
  const keys = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      return { ok: false, reason: `自定义节点「${aggLabel}」存在无效的${dirLabel}端口对象` }
    }
    if (
      typeof item.key !== 'string' ||
      !item.key ||
      item.key.length > 40 ||
      FORBIDDEN_IDENT_KEYS.has(item.key) ||
      sanitizeAggregatePortKey(item.key, '') !== item.key ||
      keys.has(item.key)
    ) {
      return { ok: false, reason: `自定义节点「${aggLabel}」${dirLabel}端口键「${String(item.key)}」无效或重复` }
    }
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 48) {
      return { ok: false, reason: `自定义节点「${aggLabel}」${dirLabel}端口「${item.key}」名称无效` }
    }
    if (!isAggregatePortMathType(item.type)) {
      return {
        ok: false,
        reason: `自定义节点「${aggLabel}」${dirLabel}端口「${item.key}」类型「${String(item.type)}」不受支持`,
      }
    }
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 200)) {
      return { ok: false, reason: `自定义节点「${aggLabel}」${dirLabel}端口「${item.key}」说明无效` }
    }
    if (isInput) {
      if (item.defaultValue !== undefined && !isValidMaterialUniformValue(item.type, item.defaultValue)) {
        return { ok: false, reason: `自定义节点「${aggLabel}」输入端口「${item.key}」默认值无效` }
      }
      if (item.previewSource !== undefined) {
        const norm = normalizePreviewSource(item.previewSource, item.type)
        if (norm === 'default' || norm !== item.previewSource) {
          return { ok: false, reason: `自定义节点「${aggLabel}」输入端口「${item.key}」预览源配置无效` }
        }
      }
    }
    keys.add(item.key)
  }
  return { ok: true }
}

/** 严格校验聚合节点列表结构、纯运算白名单、专属输出锚点唯一性、全部子图节点、无环嵌套（DAG）以及子图类型求解。 */
export function validateAggregateDefsStrict(value: unknown): ValidationResult {
  if (!Array.isArray(value) || value.length > MAX_AGGREGATES) {
    return { ok: false, reason: `自定义节点列表格式无效或超过 ${MAX_AGGREGATES} 项上限` }
  }
  const ids = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return { ok: false, reason: '存在格式损坏的自定义节点定义' }
    if (
      typeof item.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
      FORBIDDEN_IDENT_KEYS.has(item.id) ||
      ids.has(item.id)
    ) {
      return { ok: false, reason: `自定义节点标识「${String(item.id)}」无效或重复` }
    }
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 60) {
      return { ok: false, reason: `自定义节点「${item.id}」名称无效` }
    }
    if (item.en !== undefined && (typeof item.en !== 'string' || item.en.length > 48)) {
      return { ok: false, reason: `自定义节点「${item.name}」英文标识无效` }
    }
    if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 240)) {
      return { ok: false, reason: `自定义节点「${item.name}」描述字段无效` }
    }
    if (item.color !== undefined && (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color))) {
      return { ok: false, reason: `自定义节点「${item.name}」主题色格式无效` }
    }
    const inCheck = validateAggregatePortsStrict(item.inputs, true, item.name)
    if (!inCheck.ok) return inCheck
    const outCheck = validateAggregatePortsStrict(item.outputs, false, item.name)
    if (!outCheck.ok) return outCheck
    if (!isRecord(item.graph) || !Array.isArray(item.graph.nodes) || !Array.isArray(item.graph.edges)) {
      return { ok: false, reason: `自定义节点「${item.name}」缺少合法子图结构` }
    }
    if (item.frames !== undefined) {
      const fCheck = validateFramesStrict(item.frames, `自定义节点「${item.name}」`)
      if (!fCheck.ok) return fCheck
    }
    ids.add(item.id)
  }

  const list = value as AggregateNodeDef[]
  if (!validateAggregateDag(list)) {
    return { ok: false, reason: '自定义节点之间存在循环嵌套引用' }
  }

  return withIsolatedAggregates(list, () => {
    for (const agg of list) {
      const subResult = withAggregateInterface(agg, (): ValidationResult => {
        const scopeLabel = `自定义节点「${agg.name}」子图中的`
        const { nodes, edges } = agg.graph
        const inputPortsByKey = new Map(agg.inputs.map(p => [p.key, p]))
        const seenIds = new Set<string>()
        for (const rawNode of nodes) {
          const nodeRes = validateNodeStrict(rawNode, {
            scopeLabel,
            seenIds,
            aggregateInputs: inputPortsByKey,
          })
          if (!nodeRes.ok) return nodeRes
          if (!isAllowedInAggregate((rawNode as GNode).kind, agg.id, list)) {
            return {
              ok: false,
              reason: `${scopeLabel}节点「${(rawNode as GNode).id}」（${(rawNode as GNode).kind}）不允许在纯运算自定义节点内使用`,
            }
          }
        }
        for (const edge of edges) {
          if (!isValidEdge(edge)) {
            return { ok: false, reason: `${scopeLabel}存在格式无效的连线` }
          }
        }
        const outCount = nodes.filter(n => n.kind === AGGREGATE_OUTPUT_KIND).length
        if (outCount !== 1) {
          return { ok: false, reason: `自定义节点「${agg.name}」必须且仅能包含 1 个自定义输出节点` }
        }
        const solved = resolveGraphDetailed({ nodes, edges })
        if (!solved.ok) {
          return { ok: false, reason: `自定义节点「${agg.name}」类型检查未通过：${solved.diagnostic.message}` }
        }
        return { ok: true }
      })
      if (!subResult.ok) return subResult
    }
    return { ok: true }
  })
}

/** 校验可选的贴图资产字典结构与体积上限（兼容仅含元数据的本地记录与内嵌 `dataUrl` 的跨设备归档）。 */
export function validateAssetsStrict(value: unknown, maxAssets = MAX_DOCUMENT_ASSETS): ValidationResult {
  if (!isRecord(value)) return { ok: false, reason: '贴图资产字典格式无效' }
  const entries = Object.entries(value)
  if (entries.length > maxAssets) {
    return { ok: false, reason: `贴图资产数量超过 ${maxAssets} 张上限` }
  }
  for (const [key, rec] of entries) {
    if (!key.startsWith('asset:') || key.length > 64 || FORBIDDEN_IDENT_KEYS.has(key) || !isRecord(rec)) {
      return { ok: false, reason: `贴图资产标识「${key}」无效` }
    }
    if (typeof rec.name !== 'string' || rec.name.length > 120) {
      return { ok: false, reason: `贴图资产「${key}」名称无效` }
    }
    if (rec.dataUrl !== undefined) {
      if (
        typeof rec.dataUrl !== 'string' ||
        rec.dataUrl.length > MAX_IMAGE_DATA_URL_CHARS ||
        !VALID_IMAGE_DATA_URL_RE.test(rec.dataUrl)
      ) {
        return { ok: false, reason: `贴图资产「${rec.name || key}」内嵌图片数据无效或不受支持` }
      }
    }
    if (rec.rev !== undefined && (typeof rec.rev !== 'number' || !Number.isFinite(rec.rev))) {
      return { ok: false, reason: `贴图资产「${rec.name || key}」版本号无效` }
    }
    if (rec.width !== undefined && (typeof rec.width !== 'number' || rec.width < 1 || rec.width > 8192)) {
      return { ok: false, reason: `贴图资产「${rec.name || key}」宽度超出范围` }
    }
    if (rec.height !== undefined && (typeof rec.height !== 'number' || rec.height < 1 || rec.height > 8192)) {
      return { ok: false, reason: `贴图资产「${rec.name || key}」高度超出范围` }
    }
    if (
      rec.layers !== undefined &&
      (typeof rec.layers !== 'number' || !Number.isInteger(rec.layers) || rec.layers < 1 || rec.layers > 64)
    ) {
      return { ok: false, reason: `贴图资产「${rec.name || key}」层数超出范围` }
    }
    if (rec.flipY !== undefined && typeof rec.flipY !== 'boolean') {
      return { ok: false, reason: `贴图资产「${rec.name || key}」Y 轴翻转标记无效` }
    }
  }
  return { ok: true }
}

/** 纯只读严格校验整个文档（含所有内嵌自定义节点、主图全部节点、连线、引用完整性与 WGSL 类型求解）。 */
export function validateDocumentStrict(value: unknown): ValidationResult {
  if (!isRecord(value) || typeof value.name !== 'string') {
    return { ok: false, reason: '缺少有效的文档根对象或项目名称' }
  }
  if (value.preset !== undefined && !isShowcaseId(value.preset)) {
    return { ok: false, reason: `预设标识「${String(value.preset)}」无效` }
  }
  const mode = value.mode === 'aggregate' ? 'aggregate' : 'shader'
  if (value.mode !== undefined && value.mode !== 'shader' && value.mode !== 'aggregate') {
    return { ok: false, reason: `不支持的文档模式「${String(value.mode)}」` }
  }
  if (value.assets !== undefined) {
    const assetCheck = validateAssetsStrict(value.assets)
    if (!assetCheck.ok) return assetCheck
  }
  const assets = value.assets as Record<string, TextureAssetRecord> | undefined
  if (value.uniforms !== undefined) {
    const uCheck = validateMaterialUniformsStrict(value.uniforms, assets)
    if (!uCheck.ok) return uCheck
  }
  if (value.attributes !== undefined) {
    const aCheck = validateMaterialAttributesStrict(value.attributes)
    if (!aCheck.ok) return aCheck
  }
  if (value.aggregates !== undefined) {
    const aggCheck = validateAggregateDefsStrict(value.aggregates)
    if (!aggCheck.ok) return aggCheck
  }
  if (value.frames !== undefined) {
    const frameCheck = validateFramesStrict(value.frames)
    if (!frameCheck.ok) return frameCheck
  }

  const aggregates = (value.aggregates as AggregateNodeDef[] | undefined) ?? []
  const uniforms = value.uniforms as MaterialUniformDef[] | undefined
  const attributes = value.attributes as MaterialAttributeDef[] | undefined

  if (mode === 'aggregate') {
    if (typeof value.rootAggregateId !== 'string' || !aggregates.some(a => a.id === value.rootAggregateId)) {
      return { ok: false, reason: '自定义节点文档缺少有效的根自定义节点定义' }
    }
    return { ok: true }
  }

  if (!isRecord(value.graph)) {
    return { ok: false, reason: '文档缺少有效的节点图结构' }
  }
  const { nodes, edges } = value.graph
  if (!Array.isArray(nodes) || !Array.isArray(edges)) {
    return {
      ok: false,
      reason: '节点或连线列表格式无效',
    }
  }

  return withIsolatedAggregates(aggregates, (): ValidationResult => {
    const seenIds = new Set<string>()
    for (const rawNode of nodes) {
      const nodeRes = validateNodeStrict(rawNode, {
        scopeLabel: '',
        seenIds,
        uniforms,
        attributes,
        assets,
      })
      if (!nodeRes.ok) return nodeRes
      if (isAggregateAnchorKind((rawNode as GNode).kind)) {
        return {
          ok: false,
          reason: `主着色器节点图不允许包含自定义节点锚点「${(rawNode as GNode).id}」`,
        }
      }
    }
    for (const edge of edges) {
      if (!isValidEdge(edge)) {
        return { ok: false, reason: '节点图存在格式无效的连线' }
      }
    }

    const typedNodes = nodes as GNode[]
    const typedEdges = edges as Edge[]
    const matCount = typedNodes.filter(n => n.kind === 'materialOutput').length
    const mrtCount = typedNodes.filter(n => n.kind === 'mrtOutput').length
    const vertCount = typedNodes.filter(n => n.kind === 'vertexOutput').length
    if (matCount > 1 || mrtCount > 1 || vertCount > 1 || matCount + mrtCount < 1) {
      return { ok: false, reason: '主着色器节点图必须包含 1 个常规或 MRT 材质输出节点，且各类输出节点不可重复' }
    }

    const solved = resolveGraphDetailed({ nodes: typedNodes, edges: typedEdges })
    if (!solved.ok) {
      return { ok: false, reason: `节点连接或类型检查未通过：${solved.diagnostic.message}` }
    }
    return { ok: true }
  })
}
