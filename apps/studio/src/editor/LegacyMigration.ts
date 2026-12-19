/**
 * 旧版节点图存档（含原 Strata 时期格式）透明迁移器。
 * 负责将早期版本按具体类型拆分的 `kind`（如 `split.vec3`、`wgsl.addmat3`、`wgsl.castF32ToI32Vec2`、
 * `voronoiCell` 等）及对应的 `overloadParams`、输出端口名无损映射到新版单 kind 多态节点格式。
 */

import {
  adaptUniformValueForType,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_NAMES,
  catalog,
  defaultParams,
  definitionOf,
  findSignatureByInputs,
  hasSignature,
  isAttributeMathType,
  isKind,
  isUniformMathType,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveUniformDef,
  sanitizeShaderIdent,
  signatureOf,
  uniqueMaterialDefName,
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

/** 对未校验的原始 JSON 节点图对象执行原地兼容迁移（包含 `voronoiCell` → `voronoiNoise`、多插槽 `uv`、纯本地几何 + 坐标变换节点、`cameraInfo` 聚合及旧版一体式 `materialOutput` 拆分迁移）。 */
export function migrateRawDocument(value: unknown): void {
  if (!isRecord(value) || !isRecord(value.graph) || !Array.isArray(value.graph.nodes)) return
  if (value.preset === 'sapphire-jade-dissolve') {
    value.preset = 'celadon-jade'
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
      return false
    }
    if (isRecord(raw) && raw.kind === 'modelTransform' && typeof raw.id === 'string') {
      legacyModelTransformNodes.set(raw.id, {
        x: typeof raw.x === 'number' ? raw.x : 0,
        y: typeof raw.y === 'number' ? raw.y : 0,
      })
      return false
    }
    if (isRecord(raw) && raw.kind === 'output' && typeof raw.id === 'string') {
      if (hasExistingMaterialOutput) {
        legacyTextureOutputIds.add(raw.id)
        return false
      }
      const x = typeof raw.x === 'number' ? raw.x : 1200
      const y = typeof raw.y === 'number' ? raw.y : 60
      const basicId = `basicMaterial-mig-${raw.id}`
      const outId = `materialOutput-mig-${raw.id}`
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
      return { ...raw, kind: 'voronoiNoise' }
    }
    if (isRecord(raw) && raw.kind === 'uv' && typeof raw.id === 'string') {
      const ch = isRecord(raw.params) ? String(raw.params.channel ?? '0') : '0'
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
      return { ...raw, params: {} }
    }
    if (
      isRecord(raw) &&
      raw.kind === 'position' &&
      typeof raw.id === 'string' &&
      isRecord(raw.params) &&
      'space' in raw.params
    ) {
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
      const sp = String(raw.params.space ?? 'world')
      if (sp === 'world') return { ...raw, kind: 'localToWorld', params: { mode: 'normal' } }
      if (sp === 'view' || sp === 'flat') return { ...raw, kind: 'localToView', params: { mode: 'normal' } }
      if (sp === 'geometry') {
        return { ...raw, kind: 'attribute', signature: 'color', params: { refId: 'builtin:attr:normal' } }
      }
      return { ...raw, kind: 'normal', params: {} }
    }
    if (isRecord(raw) && raw.kind === 'viewDirection' && typeof raw.id === 'string') {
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
      const restParams = { ...raw.params }
      delete restParams.space
      return { ...raw, params: restParams }
    }
    if (isRecord(raw) && raw.kind === 'vertexOutput') {
      const oldParams = isRecord(raw.params) ? raw.params : {}
      const mode = oldParams.normalMode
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
      const matId = `${matKind}-migrated`
      const outId = `materialOutput-migrated`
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
    return migrateNode(raw)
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
              return false
            }
            return true
          })
          .map(raw => {
            if (!isRecord(raw) || typeof raw.from !== 'string') return raw
            const fromId = raw.from
            let next: Record<string, unknown> = raw
            if (legacyModelTransformNodes.has(fromId)) {
              const pos = legacyModelTransformNodes.get(fromId)!
              const port = typeof next.output === 'string' ? next.output : 'worldMatrix'
              const refId = legacyModelTransformPortToUniform[port] ?? 'builtin:uni:modelWorldMatrix'
              const uniNodeId = `${fromId}-${port}`
              if (!spawnedModelUniformNodes.has(uniNodeId)) {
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
              const clipNodeId = `${fromId}-toClipSpace`
              if (!spawnedClipSpaceNodes.has(clipNodeId)) {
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
              if (legacyVoronoiCellIds.has(fromId)) next = { ...next, output: 'cell' }
              else if (voronoiIds.has(fromId)) next = { ...next, output: 'f1' }
              else if (legacyUvOutputMap.has(fromId)) next = { ...next, output: legacyUvOutputMap.get(fromId)! }
              else if (legacyViewDirOutputMap.has(fromId)) {
                next = { ...next, output: legacyViewDirOutputMap.get(fromId)! }
              }
            } else if (next.output === 'vertexF32' || next.output === 'instanceF32') {
              needsEdgePrune = true
            }
            if (typeof next.to === 'string' && legacyMatOutMap.has(next.to)) {
              const pair = legacyMatOutMap.get(next.to)!
              const inp = String(next.input ?? '')
              next = {
                ...next,
                to: inp === 'opacity' || inp === 'displacement' ? pair.outId : pair.matId,
              }
            } else if (typeof next.to === 'string' && legacyTextureOutputMap.has(next.to)) {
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
    const hasSpawned = [...spawnedModelUniformNodes.keys()].some(id => id.startsWith(`${mtId}-`))
    if (!hasSpawned) {
      spawnedModelUniformNodes.set(mtId, {
        id: mtId,
        kind: 'uniform',
        x: pos.x,
        y: pos.y,
        params: { refId: 'builtin:uni:modelWorldMatrix' },
      })
    }
  }
  migratedNodes.push(...spawnedModelUniformNodes.values(), ...spawnedClipSpaceNodes.values())

  // 规整材质级 `uniforms` / `attributes` 定义，并将早期节点内联 `name` / `value` 迁移至材质级定义与只选 `refId`
  const uniformList: MaterialUniformDef[] = []
  const uniformIds = new Set<string>()
  const uniformNames = new Set<string>(BUILTIN_UNIFORM_NAMES)
  if (Array.isArray(value.uniforms)) {
    for (const item of value.uniforms) {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || uniformIds.has(item.id)) continue
      if (!isUniformMathType(item.type)) continue
      const safeName = uniqueMaterialDefName(
        typeof item.name === 'string' ? item.name : 'uParam',
        'uParam',
        uniformNames,
      )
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
  const attributeIds = new Set<string>()
  const attributeNames = new Set<string>(BUILTIN_ATTRIBUTE_NAMES)
  if (Array.isArray(value.attributes)) {
    for (const item of value.attributes) {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || attributeIds.has(item.id)) continue
      if (!isAttributeMathType(item.type)) continue
      const safeName = uniqueMaterialDefName(
        typeof item.name === 'string' ? item.name : 'aCustom',
        'aCustom',
        attributeNames,
      )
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

  for (const rawNode of migratedNodes) {
    if (!isRecord(rawNode)) continue
    if (rawNode.kind === 'uniform') {
      const p = isRecord(rawNode.params) ? rawNode.params : {}
      let refId = typeof p.refId === 'string' ? p.refId : ''
      if (!refId && typeof p.name === 'string' && p.name.trim()) {
        const legacyType =
          typeof rawNode.signature === 'string' && isUniformMathType(rawNode.signature)
            ? rawNode.signature
            : 'scalar'
        const desiredName = sanitizeShaderIdent(p.name, 'uParam')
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
      }
      const bound = resolveUniformDef(refId, uniformList)
      const targetType = bound ? bound.type : 'scalar'
      rawNode.params = { refId: bound ? bound.id : '' }
      if (targetType === uniformPrimarySig) delete rawNode.signature
      else rawNode.signature = targetType
      delete rawNode.overloadParams
    } else if (rawNode.kind === 'attribute') {
      const p = isRecord(rawNode.params) ? rawNode.params : {}
      let refId = typeof p.refId === 'string' ? p.refId : ''
      if (!refId && typeof p.name === 'string' && p.name.trim()) {
        const legacyType =
          typeof rawNode.signature === 'string' && isAttributeMathType(rawNode.signature)
            ? rawNode.signature
            : 'color'
        const desiredName = sanitizeShaderIdent(p.name, 'position')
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
      }
      const bound = resolveAttributeDef(refId, attributeList)
      const targetType = bound ? bound.type : 'color'
      rawNode.params = { refId: bound ? bound.id : '' }
      if (targetType === attributePrimarySig) delete rawNode.signature
      else rawNode.signature = targetType
      delete rawNode.overloadParams
    }
  }

  if (uniformList.length > 0) value.uniforms = uniformList
  else if ('uniforms' in value && Array.isArray(value.uniforms)) delete value.uniforms

  if (attributeList.length > 0) value.attributes = attributeList
  else if ('attributes' in value && Array.isArray(value.attributes)) delete value.attributes

  const finalEdges =
    needsEdgePrune && Array.isArray(migratedEdges)
      ? pruneInvalidEdges({
          nodes: migratedNodes as unknown as GNode[],
          edges: migratedEdges as unknown as Edge[],
        })
      : migratedEdges

  value.graph = { ...value.graph, nodes: migratedNodes, edges: finalEdges }
}
