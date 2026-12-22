/**
 * 旧版/不兼容版本节点图存档（含原 Strata 时期与早期 Starry v1/v2/v3 变更格式）兼容转换器。
 * 负责在检测到版本不兼容或历史遗留字段时尝试将主图、内嵌自定义聚合子图、旧版类型特化节点、
 * 多端口 `aggregateInput`、旧版 `materialOutput`/`modelTransform` 及过时 `preset` 转换为当前 schema，
 * 同时严禁静默丢弃或篡改无法转换的节点/参数/材质定义，确保所有未通过转换的异常节点均交由严格校验门拦截。
 */

import {
  AGGREGATE_INPUT_KIND,
  adaptUniformValueForType,
  aggregateIdFromKind,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_NAMES,
  catalog,
  defaultParams,
  definitionOf,
  findSignatureByInputs,
  hasSignature,
  isAggregateKind,
  isAggregatePortMathType,
  isAttributeMathType,
  isKind,
  isUniformMathType,
  normalizePreviewSource,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveUniformDef,
  sanitizeShaderIdent,
  signatureOf,
  uniqueMaterialDefName,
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
  type ParamValue,
  type PortType,
} from '../graph'
import { vectorTypes, type ScalarType, type Width } from '../math'
import { isShowcaseId } from '../showcase'
import { isValidParamValue } from './ParameterFormat'

/** 当前文档序列化 schema 版本号。 */
export const DOCUMENT_SCHEMA_VERSION = 3

/** 文档版本检测与兼容转换摘要（用于调用方提示用户或生成失败诊断）。 */
export interface DocumentConversionInfo {
  /** 原始文档声明的整数版本号；缺失或非整数时为 `null`。 */
  readonly sourceVersion: number | null
  /** 当前编辑器支持的 schema 版本号。 */
  readonly targetVersion: number
  /** 原始文档版本号是否与当前版本不一致（含缺失版本号、旧版或未来高版本）。 */
  readonly versionIncompatible: boolean
  /** 转换器是否对原始文档执行了实质性兼容改写。 */
  readonly converted: boolean
  /** 执行过的转换步骤说明列表。 */
  readonly notes: readonly string[]
}

/** 判断值是否为非数组普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 在对象字典中执行自有属性安全查找，阻断原型链键（如 `toString`/`__proto__`）。 */
function ownLookup<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** 分配不与当前图已有节点 ID 冲突的唯一节点 ID。 */
function allocateUniqueNodeId(base: string, usedIds: Set<string>): string {
  if (!usedIds.has(base)) {
    usedIds.add(base)
    return base
  }
  let seq = 2
  while (usedIds.has(`${base}-${seq}`)) seq++
  const id = `${base}-${seq}`
  usedIds.add(id)
  return id
}

/** 旧版短类型标签到当前 `PortType` 标识的映射表。 */
const shortTagToType: Record<string, PortType> = {
  vec2: 'uv',
  vec3: 'color',
  vec4: 'vec4',
  ivec2: 'ivec2',
  ivec3: 'ivec3',
  ivec4: 'ivec4',
  uvec2: 'uvec2',
  uvec3: 'uvec3',
  uvec4: 'uvec4',
  bvec2: 'bvec2',
  bvec3: 'bvec3',
  bvec4: 'bvec4',
}

/** 旧版标量特化节点名称到新版多态 `Kind` 的映射表。 */
const legacyScalarKindMap: Record<string, Kind> = {
  add: 'add',
  subtract: 'subtract',
  product: 'product',
  divide: 'divide',
  min: 'min',
  max: 'max',
  sin: 'sin',
  cos: 'cos',
  abs: 'abs',
  fract: 'fract',
  mixScalar: 'wgsl.mix',
  selectScalar: 'wgsl.select',
  selectBool: 'wgsl.select',
  andBool: 'wgsl.bitAnd',
  orBool: 'wgsl.bitOr',
  allBool: 'wgsl.all',
  anyBool: 'wgsl.any',
  lengthScalar: 'wgsl.length',
  distanceScalar: 'wgsl.distance',
  crossVec3: 'wgsl.cross',
  valueI32: 'wgsl.value',
  valueU32: 'wgsl.value',
  valueBool: 'wgsl.value',
}

/** 将旧版类型特化节点标识解析为新版 `{ kind, signature? }`。 */
function resolveLegacyKind(legacyKind: string): { kind: Kind; signature?: string } | null {
  if (Object.hasOwn(catalog, legacyKind)) return { kind: legacyKind }

  // 1. 拆分节点：`split.<tag>` → `split`
  if (legacyKind.startsWith('split.')) {
    const type = ownLookup(shortTagToType, legacyKind.slice('split.'.length))
    return type ? { kind: 'split', signature: type } : null
  }
  if (!legacyKind.startsWith('wgsl.')) return null
  const id = legacyKind.slice('wgsl.'.length)

  // 2. 向量/矩阵构造与广播节点：`make<vec>` / `make<mat>` / `makeMatrix` / `splat<vec>`
  const makeVec = id.match(/^make([iub]?vec[234])$/)
  if (makeVec) {
    const type = ownLookup(shortTagToType, makeVec[1]!)
    if (type) return { kind: 'combine', signature: type }
  }
  if (id === 'makeMatrix') return { kind: 'combineMatrix' }
  const makeMat = id.match(/^make(mat[234])$/)
  if (makeMat && hasSignature('combineMatrix', makeMat[1]!)) {
    return { kind: 'combineMatrix', signature: makeMat[1]! }
  }
  const splat = id.match(/^splat([iub]?vec[234])$/)
  if (splat) {
    const type = ownLookup(shortTagToType, splat[1]!)
    if (type) return { kind: 'wgsl.splat', signature: type }
  }

  // 3. 方阵运算（mat2 / mat3 / mat4）：加减乘、缩放、变换、取列、转置与行列式
  const matAdd = id.match(/^add(mat[234])$/)
  if (matAdd) return { kind: 'add', signature: matAdd[1]! }
  const matSub = id.match(/^sub(mat[234])$/)
  if (matSub) return { kind: 'subtract', signature: matSub[1]! }
  const matSimple = id.match(/^(column|transpose|determinant)(mat[234])$/)
  if (matSimple) {
    const targetKind = 'wgsl.' + matSimple[1]!
    const sig = findSignatureByInputs(targetKind, ins => ins[0]?.type === matSimple[2]!)
    return sig ? { kind: targetKind, signature: sig.id } : null
  }
  const matScale = id.match(/^scale(mat[234])$/)
  if (matScale) return { kind: 'product', signature: `${matScale[1]!},scalar->${matScale[1]!}` }
  const scalarMat = id.match(/^scalarTimes(mat[234])$/)
  if (scalarMat) return { kind: 'product', signature: `scalar,${scalarMat[1]!}->${scalarMat[1]!}` }
  const matVec = id.match(/^(mat[234])Transform$/)
  if (matVec) {
    const sig = findSignatureByInputs(
      'product',
      ins => ins[0]?.type === matVec[1]! && ins[1]?.type !== 'scalar' && !ins[1]?.type.startsWith('mat'),
    )
    return sig ? { kind: 'product', signature: sig.id } : null
  }
  const vecMat = id.match(/^transform(mat[234])$/)
  if (vecMat) {
    const sig = findSignatureByInputs(
      'product',
      ins => ins[1]?.type === vecMat[1]! && ins[0]?.type !== 'scalar' && !ins[0]?.type.startsWith('mat'),
    )
    return sig ? { kind: 'product', signature: sig.id } : null
  }
  const matTimes = id.match(/^(mat[234])Times(mat[234])$/)
  if (matTimes) {
    const sig = findSignatureByInputs('product', ins => ins[0]?.type === matTimes[1]! && ins[1]?.type === matTimes[2]!)
    return sig ? { kind: 'product', signature: sig.id } : null
  }

  // 4. 类型转换与位重解释：`cast` / `bitcast`
  const castMatch = id.match(/^(bitcast|cast)(F32|I32|U32|Bool)To(F32|I32|U32|Bool)(?:Vec([234]))?$/)
  if (castMatch) {
    const targetKind = `wgsl.${castMatch[1]!}${castMatch[3]!}`
    if (!Object.hasOwn(catalog, targetKind)) return null
    const tagToFamily: Record<string, ScalarType> = { F32: 'scalar', I32: 'int', U32: 'uint', Bool: 'bool' }
    const fromFamily = tagToFamily[castMatch[2]!]!
    const width = castMatch[4] ? (Number(castMatch[4]) as Width) : undefined
    const fromType = width ? vectorTypes[fromFamily][width] : fromFamily
    const sig = findSignatureByInputs(targetKind, ins => ins[0]?.type === fromType)
    return sig ? { kind: targetKind, signature: sig.id } : { kind: targetKind }
  }

  // 5. 向量元素访问与点积：`element<tag>` / `dot<tag>`
  const vecFamilyOp = id.match(/^(element|dot)([iub]?vec[234])$/)
  if (vecFamilyOp) {
    const targetKind = 'wgsl.' + vecFamilyOp[1]!
    const type = ownLookup(shortTagToType, vecFamilyOp[2]!)
    const sig = type ? findSignatureByInputs(targetKind, ins => ins[0]?.type === type) : undefined
    return sig ? { kind: targetKind, signature: sig.id } : { kind: targetKind }
  }

  // 6. 通用提升/按类型特化运算：`<base>(I32|U32|Bool|Scalar)?(Vec[234])?(ScalarLeft|ScalarRight|ScalarControl)?`
  const lifted = id.match(
    /^([a-zA-Z0-9]+?)(I32|U32|Bool|Scalar)?(?:Vec([234]))?(?:ScalarLeft|ScalarRight|ScalarControl)?$/,
  )
  if (!lifted) return null
  const [, rawBase, scalarTag, vecWidth] = lifted
  const fullScalar = rawBase! + (scalarTag ?? '')
  const targetKind =
    ownLookup(legacyScalarKindMap, fullScalar) ??
    ownLookup(legacyScalarKindMap, rawBase!) ??
    (Object.hasOwn(catalog, 'wgsl.' + rawBase!) ? 'wgsl.' + rawBase! : null)
  if (!targetKind || !Object.hasOwn(catalog, targetKind)) return null
  const family: ScalarType =
    scalarTag === 'I32' ? 'int' : scalarTag === 'U32' ? 'uint' : scalarTag === 'Bool' ? 'bool' : 'scalar'
  const inputType: PortType = vecWidth ? vectorTypes[family][Number(vecWidth) as Width] : family
  const sig = findSignatureByInputs(targetKind, ins => ins[0]?.type === inputType)
  return sig ? { kind: targetKind, signature: sig.id } : { kind: targetKind }
}

/** 将单个旧版类型特化节点迁移为新版单 kind 多态节点格式；若存在无法识别或畸形字段则保留原样交由校验层拒绝。 */
function migrateLegacyKindNode(raw: unknown): { node: unknown; migrated: boolean } {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return { node: raw, migrated: false }
  if (Object.hasOwn(catalog, raw.kind) || isAggregateKind(raw.kind)) {
    return { node: raw, migrated: false }
  }
  const mapped = resolveLegacyKind(raw.kind)
  if (!mapped) return { node: raw, migrated: false }
  const inheritedSig =
    !mapped.signature && typeof raw.signature === 'string' && hasSignature(mapped.kind, raw.signature)
      ? raw.signature
      : mapped.signature
  const sig = signatureOf(mapped.kind, inheritedSig)
  const fallback = defaultParams(mapped.kind, sig.id)
  const rawParams = isRecord(raw.params) ? raw.params : {}
  const params: Record<string, unknown> = {}
  for (const field of sig.params) {
    const existing = rawParams[field.key]
    // 仅在缺失参数时补齐新版本默认值；若已有值但类型/范围非法，保留原值交由严格校验拦截
    params[field.key] = existing === undefined ? fallback[field.key]! : existing
  }
  const migrated: Record<string, unknown> = {
    ...raw,
    kind: mapped.kind,
    params,
  }
  if (sig.id !== definitionOf(mapped.kind).defaultSignature.id) {
    migrated.signature = sig.id
  } else {
    delete migrated.signature
  }
  if (isRecord(raw.overloadParams)) {
    const nextOverrides: Record<string, Record<string, ParamValue>> = {}
    for (const [legacyKey, overrideValues] of Object.entries(raw.overloadParams)) {
      const target = resolveLegacyKind(legacyKey)
      if (!target || target.kind !== mapped.kind || !isRecord(overrideValues)) continue
      const targetSig = signatureOf(mapped.kind, target.signature)
      if (targetSig.id === sig.id) continue
      const validSubset: Record<string, ParamValue> = {}
      for (const [k, v] of Object.entries(overrideValues)) {
        const param = targetSig.params.find(p => p.key === k)
        if (param && isValidParamValue(param, v)) validSubset[k] = v
      }
      if (Object.keys(validSubset).length > 0) nextOverrides[targetSig.id] = validSubset
    }
    if (Object.keys(nextOverrides).length > 0) migrated.overloadParams = nextOverrides
    else delete migrated.overloadParams
  }
  return { node: migrated, migrated: true }
}

/**
 * 为已识别节点补齐新版本新增的可选默认参数（仅当字段为 `undefined` 且签名声明了默认值时补齐）。
 * 绝不覆写已存在但类型/值非法的参数，确保不兼容参数仍会被严格校验拦截。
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

/** 旧版 `modelTransform` 输出端口到内置 `Uniform` 定义 ID 的映射表。 */
const legacyModelTransformPortToUniform: Record<string, string> = {
  worldMatrix: 'builtin:uni:modelWorldMatrix',
  worldInverse: 'builtin:uni:modelWorldMatrixInverse',
  modelView: 'builtin:uni:modelViewMatrix',
  normalMatrix: 'builtin:uni:modelNormalMatrix',
  position: 'builtin:uni:modelPosition',
  scale: 'builtin:uni:modelScale',
  direction: 'builtin:uni:modelDirection',
  viewPosition: 'builtin:uni:modelViewPosition',
  radius: 'builtin:uni:modelRadius',
}

/**
 * 将旧版单节点多端口 `aggregateInput`（`params` 无 `portKey` 或出边携带具名 `output`）
 * 转换为新版单端口选择器 `aggregateInput` 节点。
 */
function migrateLegacyAggregateInputNodes(rawAgg: Record<string, unknown>): boolean {
  if (!isRecord(rawAgg.graph) || !Array.isArray(rawAgg.graph.nodes) || !Array.isArray(rawAgg.graph.edges)) {
    return false
  }
  if (!Array.isArray(rawAgg.inputs)) return false

  const rawNodes = rawAgg.graph.nodes as unknown[]
  const rawEdges = rawAgg.graph.edges as unknown[]
  const portByKey = new Map<string, { key: string; type: PortType }>()
  for (const p of rawAgg.inputs) {
    if (isRecord(p) && typeof p.key === 'string' && p.key && isAggregatePortMathType(p.type)) {
      portByKey.set(p.key, { key: p.key, type: p.type })
    }
  }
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
      const firstPort = [...portByKey.values()][0]
      referencedKeys.push(firstPort?.key ?? '')
    }

    const baseX = typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : 0
    const baseY = typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : 0
    const keyToNodeId = new Map<string, string>()

    referencedKeys.forEach((portKey, idx) => {
      const nodeId = idx === 0 ? (raw.id as string) : allocateUniqueNodeId(`${raw.id}-${idx + 1}`, usedIds)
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
    rawAgg.graph.nodes = nextNodes
    if (dropEdgeSet.size > 0) {
      rawAgg.graph.edges = rawEdges.filter(e => !dropEdgeSet.has(e))
    }
  }
  return mutated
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

/** 对原始聚合节点定义数组执行原地兼容转换（旧版 `aggregateInput`、子图旧节点、端口预览源规整与缺失默认参数补齐）。 */
export function migrateRawAggregates(rawAggregates: unknown): { converted: boolean; notes: string[] } {
  const notes: string[] = []
  if (!Array.isArray(rawAggregates)) return { converted: false, notes }

  let converted = false
  for (const item of rawAggregates) {
    if (!isRecord(item)) continue

    // 规整输入端口的预览数据源字段（由旧校验器迁入转换阶段，保持校验器纯只读）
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

    if (migrateLegacyAggregateInputNodes(item)) {
      converted = true
      notes.push(`自定义节点「${typeof item.name === 'string' ? item.name : String(item.id ?? '')}」输入锚点已升级`)
    }

    if (!isRecord(item.graph) || !Array.isArray(item.graph.nodes)) continue
    const legacyVoronoiCellIds = new Set<string>()
    let subConverted = false
    const migratedSubNodes = item.graph.nodes.map(raw => {
      if (isRecord(raw) && raw.kind === 'voronoiCell' && typeof raw.id === 'string') {
        legacyVoronoiCellIds.add(raw.id)
        subConverted = true
        return { ...raw, kind: 'voronoiNoise' }
      }
      const res = migrateLegacyKindNode(raw)
      if (res.migrated) subConverted = true
      return res.node
    })

    const voronoiIds = new Set(
      migratedSubNodes
        .filter((n): n is Record<string, unknown> => isRecord(n) && n.kind === 'voronoiNoise' && typeof n.id === 'string')
        .map(n => n.id as string),
    )

    if (Array.isArray(item.graph.edges) && (legacyVoronoiCellIds.size > 0 || voronoiIds.size > 0)) {
      item.graph.edges = item.graph.edges.map(raw => {
        if (!isRecord(raw) || typeof raw.from !== 'string' || raw.output !== undefined) return raw
        if (legacyVoronoiCellIds.has(raw.from)) {
          subConverted = true
          return { ...raw, output: 'cell' }
        }
        if (voronoiIds.has(raw.from)) {
          subConverted = true
          return { ...raw, output: 'f1' }
        }
        return raw
      })
    }

    if (subConverted) {
      item.graph.nodes = migratedSubNodes
      converted = true
      notes.push(`自定义节点「${typeof item.name === 'string' ? item.name : String(item.id ?? '')}」子图旧节点已转换`)
    }
  }

  // 在隔离的聚合作用域内为全部子图节点补齐新版本新增的可选默认参数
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
 * 检测文档版本号并对原始 JSON 文档执行原地兼容转换：
 * - 支持旧版（无版本号 / v1 / v2 / 早期 v3）与未来不兼容版本的保守转换尝试；
 * - 同步转换主着色器图与全部内嵌自定义聚合子图；
 * - 对过时或已下线的 `preset` 标识做安全清理；
 * - 严禁静默丢弃无法识别的节点、参数值或材质定义，确保后续严格校验门在所有节点无误时才放行加载。
 */
export function migrateRawDocument(value: unknown): DocumentConversionInfo {
  const notes: string[] = []
  if (!isRecord(value)) {
    return {
      sourceVersion: null,
      targetVersion: DOCUMENT_SCHEMA_VERSION,
      versionIncompatible: true,
      converted: false,
      notes,
    }
  }

  const rawVersion = value.version
  const sourceVersion =
    typeof rawVersion === 'number' && Number.isInteger(rawVersion) ? rawVersion : null
  const versionIncompatible = rawVersion !== DOCUMENT_SCHEMA_VERSION
  let converted = false

  // 1. 兼容迁移或清理已更名/已下线的 Showcase 预设标识（避免因展示案例变更导致旧存档整体失效）
  if (value.preset === 'sapphire-jade-dissolve') {
    value.preset = 'celadon-jade'
    converted = true
    notes.push('预设标识已迁移（sapphire-jade-dissolve → celadon-jade）')
  } else if (typeof value.preset === 'string' && !isShowcaseId(value.preset)) {
    const obsoletePreset = value.preset
    delete value.preset
    converted = true
    notes.push(`已移除已下线或未知预设引用「${obsoletePreset}」`)
  }

  // 2. 无论主图是否存在，优先转换全部内嵌自定义聚合节点定义与子图
  if ('aggregates' in value && value.aggregates !== undefined) {
    const aggMigration = migrateRawAggregates(value.aggregates)
    if (aggMigration.converted) {
      converted = true
      notes.push(...aggMigration.notes)
    }
  }

  if (!isRecord(value.graph) || !Array.isArray(value.graph.nodes)) {
    return {
      sourceVersion,
      targetVersion: DOCUMENT_SCHEMA_VERSION,
      versionIncompatible,
      converted,
      notes,
    }
  }

  const usedNodeIds = new Set<string>()
  for (const n of value.graph.nodes) {
    if (isRecord(n) && typeof n.id === 'string') usedNodeIds.add(n.id)
  }

  const legacyVoronoiCellIds = new Set<string>()
  const removedPropertyIds = new Set<string>()
  const legacyUvOutputMap = new Map<string, string>()
  const legacyViewDirOutputMap = new Map<string, string>()
  const legacyModelTransformNodes = new Map<string, { x: number; y: number }>()
  const legacyTextureOutputIds = new Set<string>()
  const legacyTextureOutputMap = new Map<string, { basicId: string; outId: string }>()
  const extraOutNodes: Record<string, unknown>[] = []
  const extraOutEdges: Record<string, unknown>[] = []
  const legacyMatOutMap = new Map<string, { matId: string; outId: string }>()
  const hasExistingMaterialOutput = value.graph.nodes.some(
    n => isRecord(n) && (n.kind === 'materialOutput' || n.kind === 'mrtOutput'),
  )

  const filteredRawNodes = value.graph.nodes.filter(raw => {
    if (isRecord(raw) && raw.kind === 'property') {
      if (typeof raw.id === 'string') removedPropertyIds.add(raw.id)
      converted = true
      return false
    }
    if (isRecord(raw) && raw.kind === 'modelTransform' && typeof raw.id === 'string') {
      legacyModelTransformNodes.set(raw.id, {
        x: typeof raw.x === 'number' ? raw.x : 0,
        y: typeof raw.y === 'number' ? raw.y : 0,
      })
      converted = true
      return false
    }
    if (isRecord(raw) && raw.kind === 'output' && typeof raw.id === 'string') {
      converted = true
      if (hasExistingMaterialOutput) {
        legacyTextureOutputIds.add(raw.id)
        return false
      }
      const x = typeof raw.x === 'number' ? raw.x : 1200
      const y = typeof raw.y === 'number' ? raw.y : 60
      const basicId = allocateUniqueNodeId(`basicMaterial-mig-${raw.id}`, usedNodeIds)
      const outId = allocateUniqueNodeId(`materialOutput-mig-${raw.id}`, usedNodeIds)
      legacyTextureOutputMap.set(raw.id, { basicId, outId })
      extraOutNodes.push(
        { id: basicId, kind: 'basicMaterial', x: x - 60, y, params: defaultParams('basicMaterial') },
        {
          id: outId,
          kind: 'materialOutput',
          x: x + 240,
          y,
          params: { ...defaultParams('materialOutput'), toneMapped: false },
        },
      )
      extraOutEdges.push({ from: basicId, to: outId, input: 'color' })
      return false
    }
    return true
  })

  const migratedNodes = filteredRawNodes.map(raw => {
    if (isRecord(raw) && raw.kind === 'voronoiCell' && typeof raw.id === 'string') {
      legacyVoronoiCellIds.add(raw.id)
      converted = true
      return { ...raw, kind: 'voronoiNoise' }
    }
    if (isRecord(raw) && raw.kind === 'uv' && typeof raw.id === 'string') {
      const hasLegacyChannel = isRecord(raw.params) && 'channel' in raw.params
      const ch = hasLegacyChannel ? String((raw.params as Record<string, unknown>).channel ?? '0') : '0'
      const outPort =
        ch === '1'
          ? 'uv1'
          : ch === '2'
            ? 'uv2'
            : ch === '3'
              ? 'uv3'
              : ch === 'point'
                ? 'pointUV'
                : 'uv0'
      legacyUvOutputMap.set(raw.id, outPort)
      if (hasLegacyChannel) {
        converted = true
        return { ...raw, params: {} }
      }
      return raw
    }
    if (
      isRecord(raw) &&
      raw.kind === 'position' &&
      typeof raw.id === 'string' &&
      isRecord(raw.params) &&
      'space' in raw.params
    ) {
      converted = true
      const sp = String(raw.params.space ?? 'world')
      if (sp === 'world') return { ...raw, kind: 'localToWorld', params: { mode: 'point' } }
      if (sp === 'worldDir') return { ...raw, kind: 'localToWorld', params: { mode: 'direction' } }
      if (sp === 'view') return { ...raw, kind: 'localToView', params: { mode: 'point' } }
      if (sp === 'geometry') {
        return { ...raw, kind: 'attribute', signature: 'color', params: { refId: 'builtin:attr:position' } }
      }
      return { ...raw, kind: 'position', params: {} }
    }
    if (
      isRecord(raw) &&
      raw.kind === 'normal' &&
      typeof raw.id === 'string' &&
      isRecord(raw.params) &&
      'space' in raw.params
    ) {
      converted = true
      const sp = String(raw.params.space ?? 'world')
      if (sp === 'world') return { ...raw, kind: 'localToWorld', params: { mode: 'normal' } }
      if (sp === 'view' || sp === 'flat') return { ...raw, kind: 'localToView', params: { mode: 'normal' } }
      if (sp === 'geometry') {
        return { ...raw, kind: 'attribute', signature: 'color', params: { refId: 'builtin:attr:normal' } }
      }
      return { ...raw, kind: 'normal', params: {} }
    }
    if (isRecord(raw) && raw.kind === 'viewDirection' && typeof raw.id === 'string') {
      converted = true
      const sp = isRecord(raw.params) ? String(raw.params.space ?? 'world') : 'world'
      legacyViewDirOutputMap.set(raw.id, sp === 'view' ? 'viewDirView' : 'viewDir')
      return { ...raw, kind: 'cameraInfo', params: {} }
    }
    if (
      isRecord(raw) &&
      (raw.kind === 'tangent' || raw.kind === 'fresnel' || raw.kind === 'triplanarCoord') &&
      isRecord(raw.params) &&
      'space' in raw.params
    ) {
      converted = true
      const restParams = { ...raw.params }
      delete restParams.space
      return { ...raw, params: restParams }
    }
    if (
      isRecord(raw) &&
      raw.kind === 'vertexOutput' &&
      isRecord(raw.params) &&
      Object.keys(raw.params).some(k => k !== 'normalMode')
    ) {
      converted = true
      const mode = raw.params.normalMode
      const normalMode = mode === 'flat' || mode === 'keep' ? mode : 'smooth'
      return { ...raw, params: { normalMode } }
    }
    // 仅当旧版 `materialOutput` 带有历史混合枚举 `shadingModel` 时，才拆分为独立材质节点 + 常规 `materialOutput`
    if (
      isRecord(raw) &&
      raw.kind === 'materialOutput' &&
      typeof raw.id === 'string' &&
      isRecord(raw.params) &&
      'shadingModel' in raw.params
    ) {
      converted = true
      const oldParams = raw.params
      const model = String(oldParams.shadingModel ?? 'standard')
      const matKind: Kind =
        model === 'unlit'
          ? 'basicMaterial'
          : model === 'toon'
            ? 'toonMaterial'
            : model === 'physical'
              ? 'physicalMaterial'
              : 'standardMaterial'
      const matId = allocateUniqueNodeId(`${matKind}-migrated`, usedNodeIds)
      const outId = allocateUniqueNodeId('materialOutput-migrated', usedNodeIds)
      const x = typeof raw.x === 'number' ? raw.x : 1100
      const y = typeof raw.y === 'number' ? raw.y : 40

      const matSig = signatureOf(matKind)
      const matFallback = defaultParams(matKind)
      const matParams: Record<string, ParamValue> = {}
      for (const field of matSig.params) {
        const existing = oldParams[field.key]
        matParams[field.key] = isValidParamValue(field, existing) ? existing : matFallback[field.key]!
      }

      const outSig = signatureOf('materialOutput')
      const outFallback = defaultParams('materialOutput')
      const outParams: Record<string, ParamValue> = {}
      for (const field of outSig.params) {
        const existing = oldParams[field.key]
        outParams[field.key] = isValidParamValue(field, existing) ? existing : outFallback[field.key]!
      }

      legacyMatOutMap.set(raw.id, { matId, outId })
      extraOutNodes.push({ id: outId, kind: 'materialOutput', x: x + 310, y, params: outParams })
      extraOutEdges.push({ from: matId, to: outId, input: 'color' })
      return { id: matId, kind: matKind, x, y, params: matParams }
    }
    const res = migrateLegacyKindNode(raw)
    if (res.migrated) converted = true
    return res.node
  })
  migratedNodes.push(...extraOutNodes)

  const voronoiIds = new Set(
    migratedNodes
      .filter((n): n is Record<string, unknown> => isRecord(n) && n.kind === 'voronoiNoise' && typeof n.id === 'string')
      .map(n => n.id as string),
  )
  const cameraInfoIds = new Set(
    migratedNodes
      .filter((n): n is Record<string, unknown> => isRecord(n) && n.kind === 'cameraInfo' && typeof n.id === 'string')
      .map(n => n.id as string),
  )
  const vertexOutputIds = new Set(
    migratedNodes
      .filter((n): n is Record<string, unknown> => isRecord(n) && n.kind === 'vertexOutput' && typeof n.id === 'string')
      .map(n => n.id as string),
  )
  const spawnedModelUniformNodes = new Map<string, Record<string, unknown>>()
  const spawnedClipSpaceNodes = new Map<string, Record<string, unknown>>()
  const modelUniformNodeIdByKey = new Map<string, string>()
  const clipSpaceNodeIdByFrom = new Map<string, string>()
  let needsEdgePrune = removedPropertyIds.size > 0 || legacyTextureOutputIds.size > 0

  const migratedEdges = Array.isArray(value.graph.edges)
    ? [
        ...value.graph.edges
          .filter(raw => {
            if (!isRecord(raw)) return true
            if (typeof raw.from === 'string' && removedPropertyIds.has(raw.from)) return false
            if (typeof raw.to === 'string' && removedPropertyIds.has(raw.to)) return false
            if (typeof raw.from === 'string' && legacyTextureOutputIds.has(raw.from)) return false
            if (typeof raw.to === 'string' && legacyTextureOutputIds.has(raw.to)) return false
            if (typeof raw.to === 'string' && vertexOutputIds.has(raw.to) && raw.input !== 'clipPosition') {
              converted = true
              return false
            }
            return true
          })
          .map(raw => {
            if (!isRecord(raw) || typeof raw.from !== 'string') return raw
            const fromId = raw.from
            let next: Record<string, unknown> = raw
            if (legacyModelTransformNodes.has(fromId)) {
              converted = true
              const pos = legacyModelTransformNodes.get(fromId)!
              const port = typeof next.output === 'string' ? next.output : 'worldMatrix'
              const refId = ownLookup(legacyModelTransformPortToUniform, port) ?? 'builtin:uni:modelWorldMatrix'
              const spawnKey = `${fromId}::${port}`
              let uniNodeId = modelUniformNodeIdByKey.get(spawnKey)
              if (!uniNodeId) {
                uniNodeId = allocateUniqueNodeId(`${fromId}-${port}`, usedNodeIds)
                modelUniformNodeIdByKey.set(spawnKey, uniNodeId)
                const offsetIdx = spawnedModelUniformNodes.size
                spawnedModelUniformNodes.set(uniNodeId, {
                  id: uniNodeId,
                  kind: 'uniform',
                  x: pos.x,
                  y: pos.y + offsetIdx * 90,
                  params: { refId },
                })
              }
              const copy: Record<string, unknown> = { ...next, from: uniNodeId }
              delete copy.output
              next = copy
            } else if (cameraInfoIds.has(fromId) && next.output === 'clipSpace') {
              converted = true
              let clipNodeId = clipSpaceNodeIdByFrom.get(fromId)
              if (!clipNodeId) {
                clipNodeId = allocateUniqueNodeId(`${fromId}-toClipSpace`, usedNodeIds)
                clipSpaceNodeIdByFrom.set(fromId, clipNodeId)
                const camNode = migratedNodes.find(
                  (n): n is Record<string, unknown> => isRecord(n) && n.id === fromId,
                )
                spawnedClipSpaceNodes.set(clipNodeId, {
                  id: clipNodeId,
                  kind: 'toClipSpace',
                  x: camNode && typeof camNode.x === 'number' ? camNode.x : 0,
                  y: (camNode && typeof camNode.y === 'number' ? camNode.y : 0) + 180,
                  params: { fromSpace: 'local' },
                })
              }
              next = { ...next, from: clipNodeId, output: 'clip' }
            } else if (next.output === undefined) {
              if (legacyVoronoiCellIds.has(fromId)) {
                converted = true
                next = { ...next, output: 'cell' }
              } else if (voronoiIds.has(fromId)) {
                converted = true
                next = { ...next, output: 'f1' }
              } else if (legacyUvOutputMap.has(fromId)) {
                converted = true
                next = { ...next, output: legacyUvOutputMap.get(fromId)! }
              } else if (legacyViewDirOutputMap.has(fromId)) {
                converted = true
                next = { ...next, output: legacyViewDirOutputMap.get(fromId)! }
              }
            } else if (next.output === 'vertexF32' || next.output === 'instanceF32') {
              converted = true
              needsEdgePrune = true
            }
            if (typeof next.to === 'string' && legacyMatOutMap.has(next.to)) {
              converted = true
              const pair = legacyMatOutMap.get(next.to)!
              const inp = String(next.input ?? '')
              next = {
                ...next,
                to: inp === 'opacity' || inp === 'displacement' ? pair.outId : pair.matId,
              }
            } else if (typeof next.to === 'string' && legacyTextureOutputMap.has(next.to)) {
              converted = true
              const pair = legacyTextureOutputMap.get(next.to)!
              next = {
                ...next,
                to: pair.basicId,
                input: 'baseColor',
              }
            }
            return next
          }),
        ...extraOutEdges,
      ]
    : value.graph.edges

  for (const [mtId, pos] of legacyModelTransformNodes) {
    const hasSpawned = [...modelUniformNodeIdByKey.keys()].some(k => k.startsWith(`${mtId}::`))
    if (!hasSpawned) {
      const uniId = allocateUniqueNodeId(mtId, usedNodeIds)
      spawnedModelUniformNodes.set(uniId, {
        id: uniId,
        kind: 'uniform',
        x: pos.x,
        y: pos.y,
        params: { refId: 'builtin:uni:modelWorldMatrix' },
      })
    }
  }
  migratedNodes.push(...spawnedModelUniformNodes.values(), ...spawnedClipSpaceNodes.values())

  // 规整材质级 `uniforms` / `attributes` 定义；若存在当前版本不支持的定义项，保留原样交由严格校验拦截
  const uniformList: MaterialUniformDef[] = []
  const invalidUniformEntries: unknown[] = []
  const uniformIds = new Set<string>()
  const uniformNames = new Set<string>(BUILTIN_UNIFORM_NAMES)
  if (Array.isArray(value.uniforms)) {
    for (const item of value.uniforms) {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || uniformIds.has(item.id) || !isUniformMathType(item.type)) {
        invalidUniformEntries.push(item)
        continue
      }
      const rawName = typeof item.name === 'string' ? item.name : 'uParam'
      const safeName = uniqueMaterialDefName(rawName, 'uParam', uniformNames)
      if (safeName !== item.name) converted = true
      uniformIds.add(item.id)
      uniformNames.add(safeName)
      uniformList.push({
        id: item.id,
        name: safeName,
        type: item.type,
        value: adaptUniformValueForType(item.value as MaterialUniformValue | undefined, item.type),
      })
    }
  }

  const attributeList: MaterialAttributeDef[] = []
  const invalidAttributeEntries: unknown[] = []
  const attributeIds = new Set<string>()
  const attributeNames = new Set<string>(BUILTIN_ATTRIBUTE_NAMES)
  if (Array.isArray(value.attributes)) {
    for (const item of value.attributes) {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || attributeIds.has(item.id) || !isAttributeMathType(item.type)) {
        invalidAttributeEntries.push(item)
        continue
      }
      const rawName = typeof item.name === 'string' ? item.name : 'aCustom'
      const safeName = uniqueMaterialDefName(rawName, 'aCustom', attributeNames)
      if (safeName !== item.name) converted = true
      attributeIds.add(item.id)
      attributeNames.add(safeName)
      attributeList.push({
        id: item.id,
        name: safeName,
        type: item.type,
      })
    }
  }

  const uniformPrimarySig = definitionOf('uniform').defaultSignature.id
  const attributePrimarySig = definitionOf('attribute').defaultSignature.id

  // 仅迁移早期内联 `params.name` 格式的 `uniform`/`attribute` 节点；已带无效 `refId` 的节点保留原样交由校验层报错
  for (const rawNode of migratedNodes) {
    if (!isRecord(rawNode)) continue
    if (rawNode.kind === 'uniform') {
      const p = isRecord(rawNode.params) ? rawNode.params : {}
      let refId = typeof p.refId === 'string' ? p.refId : ''
      const isLegacyInline = !refId && typeof p.name === 'string' && p.name.trim().length > 0
      if (isLegacyInline) {
        converted = true
        const legacyType =
          typeof rawNode.signature === 'string' && isUniformMathType(rawNode.signature)
            ? rawNode.signature
            : 'scalar'
        const desiredName = sanitizeShaderIdent(String(p.name), 'uParam')
        const builtinHit = BUILTIN_MATERIAL_UNIFORMS.find(
          u => u.name === desiredName && u.type === legacyType,
        )
        if (builtinHit) {
          refId = builtinHit.id
        } else {
          let matched = uniformList.find(u => u.name === desiredName && u.type === legacyType)
          if (!matched) {
            let nextId = `u_mig_${uniformList.length + 1}`
            while (uniformIds.has(nextId)) nextId = `u_mig_${uniformList.length + 1}_${Math.random().toString(36).slice(2, 6)}`
            const uniqueName = uniqueMaterialDefName(desiredName, 'uParam', uniformNames)
            matched = {
              id: nextId,
              name: uniqueName,
              type: legacyType,
              value: adaptUniformValueForType(p.value as MaterialUniformValue | undefined, legacyType),
            }
            uniformIds.add(nextId)
            uniformNames.add(uniqueName)
            uniformList.push(matched)
          }
          refId = matched.id
        }
        const bound = resolveUniformDef(refId, uniformList)
        const targetType = bound ? bound.type : 'scalar'
        rawNode.params = { refId: bound ? bound.id : '' }
        if (targetType === uniformPrimarySig) delete rawNode.signature
        else rawNode.signature = targetType
        delete rawNode.overloadParams
      } else if (refId) {
        const bound = resolveUniformDef(refId, uniformList)
        if (bound) {
          const targetType = bound.type
          if ((targetType === uniformPrimarySig && rawNode.signature !== undefined) || (targetType !== uniformPrimarySig && rawNode.signature !== targetType)) {
            if (targetType === uniformPrimarySig) delete rawNode.signature
            else rawNode.signature = targetType
            converted = true
          }
        }
      }
    } else if (rawNode.kind === 'attribute') {
      const p = isRecord(rawNode.params) ? rawNode.params : {}
      let refId = typeof p.refId === 'string' ? p.refId : ''
      const isLegacyInline = !refId && typeof p.name === 'string' && p.name.trim().length > 0
      if (isLegacyInline) {
        converted = true
        const legacyType =
          typeof rawNode.signature === 'string' && isAttributeMathType(rawNode.signature)
            ? rawNode.signature
            : 'color'
        const desiredName = sanitizeShaderIdent(String(p.name), 'position')
        const builtinHit = BUILTIN_MATERIAL_ATTRIBUTES.find(
          a => a.name === desiredName && a.type === legacyType,
        )
        if (builtinHit) {
          refId = builtinHit.id
        } else {
          let matched = attributeList.find(a => a.name === desiredName && a.type === legacyType)
          if (!matched) {
            let nextId = `a_mig_${attributeList.length + 1}`
            while (attributeIds.has(nextId)) nextId = `a_mig_${attributeList.length + 1}_${Math.random().toString(36).slice(2, 6)}`
            const uniqueName = uniqueMaterialDefName(desiredName, 'aCustom', attributeNames)
            matched = {
              id: nextId,
              name: uniqueName,
              type: legacyType,
            }
            attributeIds.add(nextId)
            attributeNames.add(uniqueName)
            attributeList.push(matched)
          }
          refId = matched.id
        }
        const bound = resolveAttributeDef(refId, attributeList)
        const targetType = bound ? bound.type : 'color'
        rawNode.params = { refId: bound ? bound.id : '' }
        if (targetType === attributePrimarySig) delete rawNode.signature
        else rawNode.signature = targetType
        delete rawNode.overloadParams
      } else if (refId) {
        const bound = resolveAttributeDef(refId, attributeList)
        if (bound) {
          const targetType = bound.type
          if ((targetType === attributePrimarySig && rawNode.signature !== undefined) || (targetType !== attributePrimarySig && rawNode.signature !== targetType)) {
            if (targetType === attributePrimarySig) delete rawNode.signature
            else rawNode.signature = targetType
            converted = true
          }
        }
      }
    }
  }

  const finalUniforms: unknown[] = [...uniformList, ...invalidUniformEntries]
  if (finalUniforms.length > 0) value.uniforms = finalUniforms
  else if ('uniforms' in value && Array.isArray(value.uniforms)) delete value.uniforms

  const finalAttributes: unknown[] = [...attributeList, ...invalidAttributeEntries]
  if (finalAttributes.length > 0) value.attributes = finalAttributes
  else if ('attributes' in value && Array.isArray(value.attributes)) delete value.attributes

  // 在隔离的聚合作用域内为主图已识别节点补齐缺失默认参数
  const scopeAggs = collectWellFormedAggregatesForParamFill(value.aggregates)
  const scopeAggIds = new Set(scopeAggs.map(a => a.id))
  withIsolatedAggregates(scopeAggs, () => {
    if (fillMissingDefaultParams(migratedNodes)) {
      converted = true
    }
  })

  // 仅当全部迁移后的节点均为受支持类型且无重复 ID 时，才对显式移除的旧版节点执行断边清理
  const canSafelyPrune = (() => {
    if (!needsEdgePrune || !Array.isArray(migratedEdges)) return false
    const seen = new Set<string>()
    for (const n of migratedNodes) {
      if (!isRecord(n) || typeof n.id !== 'string' || !n.id || seen.has(n.id)) return false
      if (typeof n.kind !== 'string') return false
      const known =
        Object.hasOwn(catalog, n.kind) ||
        (isAggregateKind(n.kind) && scopeAggIds.has(aggregateIdFromKind(n.kind)))
      if (!known) return false
      seen.add(n.id)
    }
    return true
  })()

  const finalEdges = canSafelyPrune
    ? withIsolatedAggregates(scopeAggs, () =>
        pruneInvalidEdges({
          nodes: migratedNodes as unknown as GNode[],
          edges: migratedEdges as unknown as Edge[],
        }),
      )
    : migratedEdges

  value.graph = { ...value.graph, nodes: migratedNodes, edges: finalEdges }

  if (converted && notes.length === 0) {
    notes.push('已将旧版或差异格式节点自动转换为当前版本格式')
  }

  return {
    sourceVersion,
    targetVersion: DOCUMENT_SCHEMA_VERSION,
    versionIncompatible,
    converted,
    notes,
  }
}
