/**
 * 旧版节点图存档（含原 Strata 时期格式）透明迁移器。
 * 负责将早期版本按具体类型拆分的 `kind`（如 `split.vec3`、`wgsl.addmat3`、`wgsl.castF32ToI32Vec2`、
 * `voronoiCell` 等）及对应的 `overloadParams`、输出端口名无损映射到新版单 kind 多态节点格式。
 */

import {
  catalog,
  defaultParams,
  definitionOf,
  findSignatureByInputs,
  hasSignature,
  isKind,
  signatureOf,
  type Kind,
  type ParamValue,
  type PortType,
} from '../graph'
import { vectorTypes, type ScalarType, type Width } from '../math'
import { isValidParamValue } from './ParameterFormat'

/** 判断值是否为非数组普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
    const type = shortTagToType[legacyKind.slice('split.'.length)]
    return type ? { kind: 'split', signature: type } : null
  }
  if (!legacyKind.startsWith('wgsl.')) return null
  const id = legacyKind.slice('wgsl.'.length)

  // 2. 向量/矩阵构造与广播节点：`make<vec>` / `make<mat>` / `makeMatrix` / `splat<vec>`
  const makeVec = id.match(/^make([iub]?vec[234])$/)
  if (makeVec) {
    const type = shortTagToType[makeVec[1]!]
    if (type) return { kind: 'combine', signature: type }
  }
  if (id === 'makeMatrix') return { kind: 'combineMatrix' }
  const makeMat = id.match(/^make(mat[234])$/)
  if (makeMat && hasSignature('combineMatrix', makeMat[1]!)) {
    return { kind: 'combineMatrix', signature: makeMat[1]! }
  }
  const splat = id.match(/^splat([iub]?vec[234])$/)
  if (splat) {
    const type = shortTagToType[splat[1]!]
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
    if (!isKind(targetKind)) return null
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
    const type = shortTagToType[vecFamilyOp[2]!]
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
    legacyScalarKindMap[fullScalar] ??
    legacyScalarKindMap[rawBase!] ??
    (isKind('wgsl.' + rawBase!) ? 'wgsl.' + rawBase! : null)
  if (!targetKind || !isKind(targetKind)) return null
  const family: ScalarType =
    scalarTag === 'I32' ? 'int' : scalarTag === 'U32' ? 'uint' : scalarTag === 'Bool' ? 'bool' : 'scalar'
  const inputType: PortType = vecWidth ? vectorTypes[family][Number(vecWidth) as Width] : family
  const sig = findSignatureByInputs(targetKind, ins => ins[0]?.type === inputType)
  return sig ? { kind: targetKind, signature: sig.id } : { kind: targetKind }
}

/** 将单个旧版节点对象迁移为新版单 kind 多态节点格式，保留有效参数与重载覆盖值。 */
function migrateNode(raw: unknown): unknown {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return raw
  if (isKind(raw.kind)) return raw
  const mapped = resolveLegacyKind(raw.kind)
  if (!mapped) return raw
  const inheritedSig =
    !mapped.signature && typeof raw.signature === 'string' && hasSignature(mapped.kind, raw.signature)
      ? raw.signature
      : mapped.signature
  const sig = signatureOf(mapped.kind, inheritedSig)
  const fallback = defaultParams(mapped.kind, sig.id)
  const rawParams = isRecord(raw.params) ? raw.params : {}
  const params: Record<string, ParamValue> = {}
  for (const field of sig.params) {
    const existing = rawParams[field.key]
    params[field.key] = isValidParamValue(field, existing) ? existing : fallback[field.key]!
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
  return migrated
}

/** 对未校验的原始 JSON 节点图对象执行原地兼容迁移（包含 `voronoiCell` → `voronoiNoise` 多输出迁移）。 */
export function migrateRawDocument(value: unknown): void {
  if (!isRecord(value) || !isRecord(value.graph) || !Array.isArray(value.graph.nodes)) return
  const legacyVoronoiCellIds = new Set<string>()
  const migratedNodes = value.graph.nodes.map(raw => {
    if (isRecord(raw) && raw.kind === 'voronoiCell' && typeof raw.id === 'string') {
      legacyVoronoiCellIds.add(raw.id)
      return { ...raw, kind: 'voronoiNoise' }
    }
    return migrateNode(raw)
  })
  const voronoiIds = new Set(
    migratedNodes
      .filter((n): n is Record<string, unknown> => isRecord(n) && n.kind === 'voronoiNoise' && typeof n.id === 'string')
      .map(n => n.id as string),
  )
  const migratedEdges = Array.isArray(value.graph.edges)
    ? value.graph.edges.map(raw => {
        if (!isRecord(raw) || typeof raw.from !== 'string' || raw.output !== undefined) return raw
        if (legacyVoronoiCellIds.has(raw.from)) return { ...raw, output: 'cell' }
        if (voronoiIds.has(raw.from)) return { ...raw, output: 'f1' }
        return raw
      })
    : value.graph.edges
  value.graph = { ...value.graph, nodes: migratedNodes, edges: migratedEdges }
}
