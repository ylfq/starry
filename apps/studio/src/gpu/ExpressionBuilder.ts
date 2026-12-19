/**
 * Three.js TSL 着色器表达式适配器。
 * 将节点图无关的 `ShaderOps<Node>` 映射到 TSL 原语、3D 几何/观察上下文、位图采样与共享 `UniformStore`。
 */

import {
  abs,
  add,
  attribute,
  bitangentLocal,
  bool,
  bvec2,
  bvec3,
  bvec4,
  cameraFar,
  cameraNear,
  cameraNormalMatrix,
  cameraPosition,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  deltaTime,
  dFdx,
  dFdy,
  div,
  dot,
  element,
  float,
  floor,
  fract,
  frameId,
  frontFacing,
  instanceIndex,
  int,
  ivec2,
  ivec3,
  ivec4,
  mat2,
  mat3,
  mat4,
  max,
  min,
  mix,
  modelDirection,
  modelNormalMatrix,
  modelPosition,
  modelRadius,
  modelScale,
  modelViewMatrix,
  modelViewPosition,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  mul,
  normalize,
  normalLocal,
  normalWorld,
  packNormalToRGB,
  parallaxDirection,
  pointUV,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  radians,
  remap,
  remapClamp,
  screenDPR,
  screenSize,
  select,
  sin,
  split,
  sqrt,
  step,
  sub,
  tangentLocal,
  texture,
  uint,
  unpackRGBToNormal,
  uv,
  uvec2,
  uvec3,
  uvec4,
  varying,
  vec2,
  vec3,
  vec4,
  vertexColor,
  vertexIndex,
  viewport,
} from 'three/tsl'
import {
  VarNode,
  type InterpolationSamplingMode,
  type InterpolationSamplingType,
  type Node,
} from 'three/webgpu'
import {
  compileGraph,
  createCompileSession,
  findBuiltinUniformDef,
  resolveAttributeDef,
  sanitizeShaderIdent,
  tslTypeOf,
  uniformValueToLanes,
  type AggregateNodeDef,
  type CompileSession,
  type Graph,
  type GraphIndex,
  type MaterialDefinitions,
  type ShaderBuiltin,
  type ShaderOps,
  type TextureSampleOptions,
  type TextureSampleResult,
  type VaryingInterpolation,
  type VaryingSampling,
} from '../graph'
import {
  isScalarType,
  laneCount,
  laneType,
  matrixSize,
  type MathType,
  type MatrixType,
  type ScalarType,
  type VectorType,
} from '../math'
import { gpuIntrinsic, gpuMath } from './MathOps'
import type { AnalyticThumbSphere } from './AnalyticThumbSphere'
import { evaluateMaterialShade, type EnvPmremSampler } from './MaterialLighting'
import type { TextureAssetStore } from './TextureAssetStore'
import type { UniformStore } from './UniformStore'

/** 表达式编译目标阶段：区分三维片元、三维顶点、二维平面缩略图、解析球面缩略图与单点 Compute 回读。 */
export type EvalStage = 'fragment' | 'vertex' | 'thumbnail-plane' | 'thumbnail-sphere' | 'compute'

/** 顶点阶段局部坐标采样覆写上下文（供切平面微差分变形法线求解注入偏移采样点并抑制重复 Varying 声明）。 */
export interface VertexProbeContext {
  readonly positionLocal: Node<'vec3'>
  readonly isDerivativeProbe?: boolean | undefined
}

type NodeCtor = (...args: Node[]) => Node

/** 按具体 `VectorType` 索引的 TSL 向量构造器表。 */
const vectorCtors: Record<VectorType, NodeCtor> = {
  uv: vec2 as unknown as NodeCtor,
  color: vec3 as unknown as NodeCtor,
  vec4: vec4 as unknown as NodeCtor,
  ivec2: ivec2 as unknown as NodeCtor,
  ivec3: ivec3 as unknown as NodeCtor,
  ivec4: ivec4 as unknown as NodeCtor,
  uvec2: uvec2 as unknown as NodeCtor,
  uvec3: uvec3 as unknown as NodeCtor,
  uvec4: uvec4 as unknown as NodeCtor,
  bvec2: bvec2 as unknown as NodeCtor,
  bvec3: bvec3 as unknown as NodeCtor,
  bvec4: bvec4 as unknown as NodeCtor,
}

/** 按具体 `MatrixType` 索引的 TSL 方阵构造器表。 */
const matrixCtors: Record<MatrixType, NodeCtor> = {
  mat2: mat2 as unknown as NodeCtor,
  mat3: mat3 as unknown as NodeCtor,
  mat4: mat4 as unknown as NodeCtor,
}

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const asNode = (v: Node | number): Node => (typeof v === 'number' ? float(v) : v)
const binary = (op: (a: Node, b: Node) => Node) => (a: Node | number, b: Node | number) => op(asNode(a), asNode(b))
const unary = (op: (a: Node) => Node) => (a: Node | number) => op(asNode(a))
const dFdxOf = dFdx as unknown as (a: Node) => Node
const dFdyOf = dFdy as unknown as (a: Node) => Node
const selectOf = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const remapOf = remap as unknown as (v: Node, iLo: Node, iHi: Node, oLo: Node, oHi: Node) => Node
const remapClampOf = remapClamp as unknown as (v: Node, iLo: Node, iHi: Node, oLo: Node, oHi: Node) => Node
const packNormalOf = packNormalToRGB as unknown as (n: Node) => Node
const unpackNormalOf = unpackRGBToNormal as unknown as (rgb: Node) => Node

/** 生成指定标量族的 TSL 零值常量节点。 */
function zeroScalar(family: ScalarType): Node {
  switch (family) {
    case 'int':
      return int(0)
    case 'uint':
      return uint(0)
    case 'bool':
      return bool(false)
    default:
      return float(0)
  }
}

/** 按标量类型索引的 TSL 标量显式转换表。 */
const scalarCasts: Record<ScalarType, (node: Node) => Node> = {
  scalar: float as unknown as (node: Node) => Node,
  int: int as unknown as (node: Node) => Node,
  uint: uint as unknown as (node: Node) => Node,
  bool: bool as unknown as (node: Node) => Node,
}

/** 将 TSL 标量节点显式转换到目标标量族。 */
function castScalar(value: Node, to: ScalarType): Node {
  return scalarCasts[to](value)
}

/** 按隐式转换规则生成合法 WGSL 转换节点（支持 `gen<1> -> gen<N>` 扩展与 `f32 / i32 / u32` 互转）。 */
function castValue(value: Node, from: MathType, to: MathType): Node {
  if (from === to) return value
  const fromWidth = laneCount(from)
  const toWidth = laneCount(to)
  const fromScalar = laneType(from)
  const toScalar = laneType(to)
  if (fromWidth === 1 && toWidth === 1) return castScalar(value, toScalar)
  if (fromWidth === 1 && toWidth >= 2) {
    const lane = fromScalar === toScalar ? value : castScalar(value, toScalar)
    return vectorCtors[to as VectorType](lane)
  }
  if (fromWidth === toWidth && toWidth >= 2 && !matrixSize(from) && !matrixSize(to)) {
    return vectorCtors[to as VectorType](value)
  }
  return value
}

/** 生成任意具体 `MathType` 对应的 TSL 零值（标量、全零向量或全零方阵）。 */
function zeroValue(type: MathType): Node {
  const mSize = matrixSize(type)
  if (mSize) return matrixCtors[type as MatrixType](...Array<Node>(mSize * mSize).fill(float(0)))
  if (laneCount(type) === 1) return zeroScalar(laneType(type))
  return vectorCtors[type as VectorType](zeroScalar(laneType(type)))
}

/** 按 WGSL 跨阶段 IO 规则规整 `VaryingNode` 插值与采样参数（整数强制 `flat`，消除非法修饰组合）。 */
function normalizeVaryingOptions(
  type: MathType,
  interpolation: VaryingInterpolation,
  sampling: VaryingSampling,
): {
  type: InterpolationSamplingType
  sampling: InterpolationSamplingMode | null
  isDefault: boolean
} {
  const family = laneType(type)
  if (family === 'int' || family === 'uint') {
    const effSampling = sampling === 'first' ? ('first' as InterpolationSamplingMode) : ('either' as InterpolationSamplingMode)
    return {
      type: 'flat' as InterpolationSamplingType,
      sampling: effSampling,
      isDefault: sampling !== 'first',
    }
  }
  if (interpolation === 'flat') {
    const effSampling =
      sampling === 'first' || sampling === 'either' ? (sampling as InterpolationSamplingMode) : null
    return { type: 'flat' as InterpolationSamplingType, sampling: effSampling, isDefault: false }
  }
  const effSampling =
    sampling === 'center' || sampling === 'centroid' || sampling === 'sample'
      ? (sampling as InterpolationSamplingMode)
      : null
  return {
    type: interpolation as InterpolationSamplingType,
    sampling: effSampling,
    isDefault: interpolation === 'perspective' && effSampling === null,
  }
}

function identityMat3(): Node {
  return mat3(float(1), float(0), float(0), float(0), float(1), float(0), float(0), float(0), float(1))
}

function identityMat4(): Node {
  return mat4(
    float(1), float(0), float(0), float(0),
    float(0), float(1), float(0), float(0),
    float(0), float(0), float(1), float(0),
    float(0), float(0), float(0), float(1),
  )
}

/** 解析内置默认 `Uniform`（确保 `Uniform` 节点与所有具名便捷节点共用完全一致的底层数据源与阶段回退规则）。 */
function resolveBuiltinUniform(
  name: string,
  stage: EvalStage,
  sphereFrame: AnalyticThumbSphere | undefined,
  seconds: Node<'float'>,
): Node {
  if (name === 'time') return seconds
  if (stage === 'compute') {
    switch (name) {
      case 'deltaTime':
        return float(1 / 60)
      case 'frameId':
        return uint(0)
      case 'screenSize':
        return vec2(1024, 1024)
      case 'screenDPR':
      case 'modelRadius':
        return float(1)
      case 'viewport':
        return vec4(0, 0, 1024, 1024)
      case 'cameraPosition':
        return vec3(0, 0.35, 3.2)
      case 'cameraNear':
        return float(0.1)
      case 'cameraFar':
        return float(40)
      case 'modelScale':
        return vec3(1, 1, 1)
      case 'modelDirection':
        return vec3(0, 0, 1)
      case 'modelNormalMatrix':
      case 'cameraNormalMatrix':
        return identityMat3()
      case 'modelWorldMatrix':
      case 'modelWorldMatrixInverse':
      case 'modelViewMatrix':
      case 'cameraViewMatrix':
      case 'cameraWorldMatrix':
      case 'cameraProjectionMatrix':
      case 'cameraProjectionMatrixInverse':
        return identityMat4()
      default:
        return vec3(0, 0, 0)
    }
  }

  if (sphereFrame) {
    switch (name) {
      case 'deltaTime':
        return deltaTime
      case 'frameId':
        return frameId
      case 'screenSize':
        return screenSize
      case 'screenDPR':
        return screenDPR
      case 'viewport':
        return viewport
      case 'cameraPosition':
        return vec3(0, 0, 3.15)
      case 'cameraNear':
        return float(0.1)
      case 'cameraFar':
        return float(40)
      case 'modelPosition':
      case 'modelViewPosition':
        return vec3(0, 0, 0)
      case 'modelScale':
        return vec3(1, 1, 1)
      case 'modelDirection':
        return vec3(0, 0, 1)
      case 'modelRadius':
        return float(1)
      case 'modelNormalMatrix':
      case 'cameraNormalMatrix':
        return identityMat3()
      case 'modelWorldMatrix':
      case 'modelWorldMatrixInverse':
      case 'modelViewMatrix':
      case 'cameraViewMatrix':
      case 'cameraWorldMatrix':
      case 'cameraProjectionMatrix':
      case 'cameraProjectionMatrixInverse':
        return identityMat4()
      default:
        return vec3(0, 0, 0)
    }
  }

  switch (name) {
    case 'deltaTime':
      return deltaTime
    case 'frameId':
      return frameId
    case 'screenSize':
      return screenSize
    case 'screenDPR':
      return screenDPR
    case 'viewport':
      return viewport
    case 'cameraPosition':
      return cameraPosition
    case 'cameraViewMatrix':
      return cameraViewMatrix
    case 'cameraWorldMatrix':
      return cameraWorldMatrix
    case 'cameraProjectionMatrix':
      return cameraProjectionMatrix
    case 'cameraProjectionMatrixInverse':
      return cameraProjectionMatrixInverse
    case 'cameraNormalMatrix':
      return cameraNormalMatrix
    case 'cameraNear':
      return cameraNear
    case 'cameraFar':
      return cameraFar
    case 'modelWorldMatrix':
      return modelWorldMatrix
    case 'modelWorldMatrixInverse':
      return modelWorldMatrixInverse
    case 'modelViewMatrix':
      return modelViewMatrix
    case 'modelNormalMatrix':
      return modelNormalMatrix
    case 'modelPosition':
      return modelPosition
    case 'modelScale':
      return modelScale
    case 'modelDirection':
      return modelDirection
    case 'modelViewPosition':
      return modelViewPosition
    case 'modelRadius':
      return modelRadius
    default:
      return float(0)
  }
}

/** 按当前目标阶段解析非 Uniform / 非原始 Attribute 的阶段派生量与 WGSL 硬件内建访问器。 */
function resolveBuiltin(
  kind: ShaderBuiltin,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
  vertexPosOverride?: Node<'vec3'>,
): Node {
  if (stage === 'compute') {
    switch (kind) {
      case 'frontFacing':
        return bool(true)
      case 'vertexIndex':
      case 'instanceIndex':
        return uint(0)
      case 'pointUV':
        return vec2(0.5, 0.5)
      case 'vertexAlpha':
        return float(1)
      case 'vertexColor':
        return vec3(1, 1, 1)
      case 'normalLocal':
      case 'normalWorld':
      case 'viewDirectionView':
        return vec3(0, 0, 1)
      case 'tangentLocal':
        return vec3(1, 0, 0)
      case 'bitangentLocal':
        return vec3(0, 1, 0)
      default:
        return vec3(0, 0, 0)
    }
  }

  if (sphereFrame) {
    switch (kind) {
      case 'positionLocal':
      case 'positionWorld':
        return sphereFrame.position
      case 'normalLocal':
      case 'normalWorld':
        return sphereFrame.normal
      case 'tangentLocal':
        return sphereFrame.tangent
      case 'bitangentLocal':
        return sphereFrame.bitangent
      case 'viewDirectionView':
        return sphereFrame.viewDir
      case 'pointUV':
        return sphereFrame.uv
      case 'vertexIndex':
      case 'instanceIndex':
        return uint(0)
      case 'vertexColor':
        return vec3(1, 1, 1)
      case 'vertexAlpha':
        return float(1)
      case 'frontFacing':
        return bool(true)
    }
  }

  const allowFragmentBuiltins =
    stage === 'fragment' || stage === 'thumbnail-plane' || stage === 'thumbnail-sphere'
  switch (kind) {
    case 'positionLocal':
      if (vertexPosOverride) return vertexPosOverride
      return stage === 'vertex' ? positionGeometry : positionLocal
    case 'positionWorld':
      if (vertexPosOverride) return modelWorldMatrix.mul(vec4(vertexPosOverride, float(1))).xyz
      return stage === 'vertex' ? modelWorldMatrix.mul(vec4(positionGeometry, float(1))).xyz : positionWorld
    case 'normalLocal':
      return normalLocal.normalize()
    case 'normalWorld':
      return normalWorld.normalize()
    case 'tangentLocal':
      return tangentLocal.normalize()
    case 'bitangentLocal':
      return (bitangentLocal as unknown as Node<'vec3'>).normalize()
    case 'viewDirectionView':
      return positionViewDirection.normalize()
    case 'pointUV':
      return allowFragmentBuiltins ? pointUV : uv()
    case 'vertexIndex':
      return vertexIndex
    case 'instanceIndex':
      return instanceIndex
    case 'vertexColor':
      return vertexColor().rgb
    case 'vertexAlpha':
      return vertexColor().a
    case 'frontFacing':
      return allowFragmentBuiltins ? frontFacing : bool(true)
  }
}

/** 执行 2D 或三平面（Triplanar）位图贴图采样。 */
function buildTextureSample(
  assets: TextureAssetStore | undefined,
  assetId: string,
  coordNode: Node,
  options: TextureSampleOptions,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
): TextureSampleResult<Node> {
  if (!assets || stage === 'compute') {
    return { color: vec3(0.5, 0.5, 0.5), alpha: float(1) }
  }
  const tex = assets.acquire(assetId, options.wrap, options.colorSpace)
  if (!options.triplanar) {
    const sampled = new VarNode(texture(tex, coordNode), null, true)
    return { color: split(sampled, 'xyz'), alpha: split(sampled, 'w') }
  }

  // 三平面无接缝采样：按世界法线（或缩略图解析球面法线）绝对值 4 次幂加权混合 YZ / XZ / XY 三轴投影
  const nrm = sphereFrame ? sphereFrame.normal : normalWorld
  const pos = sphereFrame ? sphereFrame.position : positionWorld
  const an = abs(nrm)
  const wx = pow(an.x, float(4))
  const wy = pow(an.y, float(4))
  const wz = pow(an.z, float(4))
  const wSum = wx.add(wy).add(wz).max(0.0001)
  const bx = wx.div(wSum)
  const by = wy.div(wSum)
  const bz = wz.div(wSum)

  const sx = texture(tex, vec2(pos.z, pos.y).mul(0.5).add(0.5))
  const sy = texture(tex, vec2(pos.x, pos.z).mul(0.5).add(0.5))
  const sz = texture(tex, vec2(pos.x, pos.y).mul(0.5).add(0.5))
  const blended = new VarNode(sx.mul(bx).add(sy.mul(by)).add(sz.mul(bz)), null, true)
  return { color: split(blended, 'xyz'), alpha: split(blended, 'w') }
}

/** 构造面向指定求值阶段（Fragment / Vertex / Plane or Sphere Thumbnail / Compute）的 TSL `ShaderOps<Node>` 实例。 */
export function createTslOps(
  store: UniformStore,
  coord: Node<'vec2'>,
  usedUniforms?: Set<string>,
  stage: EvalStage = 'fragment',
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  sphereFrame?: AnalyticThumbSphere,
  materialDefs?: MaterialDefinitions,
  vertexProbe?: VertexProbeContext,
): ShaderOps<Node> {
  const allowDerivatives =
    stage === 'fragment' || stage === 'thumbnail-plane' || stage === 'thumbnail-sphere'
  const addOp = binary(add as unknown as (a: Node, b: Node) => Node)
  const subOp = binary(sub as unknown as (a: Node, b: Node) => Node)
  const mulOp = binary(mul as unknown as (a: Node, b: Node) => Node)
  const divOp = binary(div as unknown as (a: Node, b: Node) => Node)
  const absOp = unary(abs as unknown as (a: Node) => Node)
  const ops: ShaderOps<Node> = {
    n: v => float(v),
    scalar: (family, v) =>
      family === 'bool'
        ? bool(Boolean(v))
        : family === 'int'
          ? int(Math.trunc(v))
          : family === 'uint'
            ? uint(Math.max(0, Math.trunc(v)))
            : float(v),
    zero: zeroValue,
    let: value => new VarNode(value, null, true),
    cast: castValue,
    vec: (type, ...args) => vectorCtors[type](...args),
    mat: (type, ...args) => matrixCtors[type](...args),
    comp: (vector, key) => split(vector, key),
    col: (matrix, index) => matColumn(matrix, uint(index)),
    add: addOp,
    sub: subOp,
    mul: mulOp,
    div: divOp,
    min: binary(min as unknown as (a: Node, b: Node) => Node),
    max: binary(max as unknown as (a: Node, b: Node) => Node),
    pow: binary(pow as unknown as (a: Node, b: Node) => Node),
    step: binary(step as unknown as (a: Node, b: Node) => Node),
    mix: (a, b, t) => (mix as unknown as (x: Node, y: Node, w: Node) => Node)(asNode(a), asNode(b), asNode(t)),
    clamp: (v, lo, hi) => (clamp as unknown as (x: Node, l: Node, h: Node) => Node)(asNode(v), asNode(lo), asNode(hi)),
    dot: (a, b) => (dot as unknown as (x: Node, y: Node) => Node)(a, b),
    normalize: v => (normalize as unknown as (x: Node) => Node)(v),
    packNormal: nrm => packNormalOf(nrm),
    unpackNormal: rgb => unpackNormalOf(rgb),
    remap: (val, inLow, inHigh, outLow, outHigh, clamped) => {
      const spanAbs = absOp(subOp(inHigh, inLow)) as Node<'float'>
      const nearZero = spanAbs.lessThan(1e-5)
      const safeHigh = selectOf(nearZero, addOp(inLow, 1e-5), inHigh)
      return clamped
        ? remapClampOf(val, inLow, safeHigh, outLow, outHigh)
        : remapOf(val, inLow, safeHigh, outLow, outHigh)
    },
    fract: unary(fract as unknown as (a: Node) => Node),
    floor: unary(floor as unknown as (a: Node) => Node),
    abs: absOp,
    sin: unary(sin as unknown as (a: Node) => Node),
    cos: unary(cos as unknown as (a: Node) => Node),
    radians: unary(radians as unknown as (a: Node) => Node),
    sqrt: unary(sqrt as unknown as (a: Node) => Node),
    math: (spec, args) => gpuMath(spec, args),
    intrinsic: (kind, args, inputTypes, outputType) => gpuIntrinsic(kind, args, inputTypes, outputType, ops),
    param: (id, key, value, channel, valueType = 'scalar') =>
      store.acquire(id, key, value, channel, valueType, usedUniforms),
    uniform: (refId, type) => {
      if (!refId) return zeroValue(type)
      const builtin = findBuiltinUniformDef(refId)
      if (builtin) {
        if (builtin.type !== type) return zeroValue(type)
        return resolveBuiltinUniform(builtin.name, stage, sphereFrame, store.seconds)
      }
      const def = materialDefs?.uniforms?.find(u => u.id === refId)
      if (!def || def.type !== type) return zeroValue(type)
      const lanes = uniformValueToLanes(def.value, type)
      if (isScalarType(type)) {
        return store.acquireMaterialUniform(def.id, lanes[0] ?? 0, undefined, type, usedUniforms)
      }
      const channels = lanes.map((val, i) =>
        store.acquireMaterialUniform(def.id, val, i, type, usedUniforms),
      )
      if (matrixSize(type)) return matrixCtors[type as MatrixType](...channels)
      return vectorCtors[type as VectorType](...channels)
    },
    varying: (value, type, rawName, interpolation, sampling) => {
      if (stage === 'compute' || sphereFrame !== undefined || vertexProbe?.isDerivativeProbe) return value
      const trimmed = rawName.trim()
      const safeName = trimmed ? sanitizeShaderIdent(trimmed, 'v_custom') : undefined
      const vNode = varying(value, safeName)
      const norm = normalizeVaryingOptions(type, interpolation, sampling)
      if (!norm.isDefault) {
        vNode.setInterpolation(norm.type, norm.sampling ?? undefined)
      }
      return vNode
    },
    attribute: (refId, type) => {
      if (!refId) return zeroValue(type)
      const def = resolveAttributeDef(refId, materialDefs?.attributes)
      if (!def || def.type !== type) return zeroValue(type)
      const safeName = sanitizeShaderIdent(def.name, '')
      if (!safeName) return zeroValue(type)
      // 主 UV0 属性与画布采样坐标 `coord` 严格同源（统一兼容离屏烘焙 coordOverride、球面缩略图与 Compute 读数）
      if (refId === 'builtin:attr:uv' && type === 'uv') return coord
      if (vertexProbe?.positionLocal && safeName === 'position' && type === 'color') {
        return vertexProbe.positionLocal
      }
      if (stage === 'compute') {
        if ((safeName === 'uv' || safeName === 'uv1' || safeName === 'uv2' || safeName === 'uv3') && type === 'uv') {
          return coord
        }
        if (safeName === 'tangent' && type === 'vec4') return vec4(1, 0, 0, 1)
        return zeroValue(type)
      }
      if (sphereFrame) {
        if (safeName === 'position' && type === 'color') return sphereFrame.position
        if (safeName === 'normal' && type === 'color') return sphereFrame.normal
        if ((safeName === 'uv' || safeName === 'uv1' || safeName === 'uv2' || safeName === 'uv3') && type === 'uv') {
          return sphereFrame.uv
        }
        if (safeName === 'tangent' && type === 'vec4') return vec4(sphereFrame.tangent, float(1))
        if (safeName === 'tangent' && type === 'color') return sphereFrame.tangent
        if (safeName === 'color' && type === 'color') return vec3(1, 1, 1)
        if (safeName === 'skinWeight' && type === 'vec4') return vec4(1, 0, 0, 0)
        if (safeName === 'skinIndex' && type === 'uvec4') return uvec4(0, 0, 0, 0)
      }
      return attribute(safeName, tslTypeOf(type))
    },
    builtin: kind => resolveBuiltin(kind, stage, sphereFrame, vertexProbe?.positionLocal),
    dpdx: v => (allowDerivatives ? dFdxOf(asNode(v)) : mulOp(v, 0)),
    dpdy: v => (allowDerivatives ? dFdyOf(asNode(v)) : mulOp(v, 0)),
    sampleTexture: (assetId, uvNode, options) =>
      buildTextureSample(assets, assetId, uvNode, options, stage, sphereFrame),
    parallaxUV: (uvNode, heightNode, depthNode) => {
      if (!allowDerivatives) return asNode(uvNode)
      const viewXY = sphereFrame
        ? vec2(sphereFrame.viewDir.dot(sphereFrame.tangent), sphereFrame.viewDir.dot(sphereFrame.bitangent))
        : vectorCtors.uv(split(parallaxDirection, 'x'), split(parallaxDirection, 'y'))
      const hDelta = mulOp(subOp(heightNode, 0.5), depthNode)
      const offset = mulOp(viewXY, hDelta)
      return subOp(uvNode, offset)
    },
    shadeMaterial: spec => evaluateMaterialShade(spec, stage, envSampler, sphereFrame),
  }
  return ops
}

/** 为独立编辑的聚合节点预览测试台构建 `aggregateInput` 实参表（仅用于独立编辑预览，不进入外部着色器调用）。 */
function buildAggregatePreviewInputs(
  def: AggregateNodeDef,
  store: UniformStore,
  coord: Node<'vec2'>,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
  usedUniforms?: Set<string>,
): Map<string, Node> {
  const map = new Map<string, Node>()
  for (const port of def.inputs) {
    if (port.previewSource === 'uv' && port.type === 'uv') {
      map.set(port.key, sphereFrame ? sphereFrame.uv : coord)
      continue
    }
    if (port.previewSource === 'position' && port.type === 'color') {
      if (stage === 'compute') {
        map.set(port.key, vec3(0.5, 0.5, 0))
      } else if (sphereFrame) {
        map.set(port.key, sphereFrame.position)
      } else if (stage === 'fragment') {
        map.set(port.key, positionLocal)
      } else {
        map.set(port.key, vec3(split(coord, 'x') as Node<'float'>, split(coord, 'y') as Node<'float'>, float(0)))
      }
      continue
    }
    if (port.previewSource === 'time' && port.type === 'scalar') {
      map.set(port.key, store.seconds)
      continue
    }
    const lanes = uniformValueToLanes(port.defaultValue, port.type)
    if (isScalarType(port.type)) {
      map.set(
        port.key,
        store.acquireAggregateInput(def.id, port.key, lanes[0] ?? 0, undefined, port.type, usedUniforms),
      )
    } else {
      const channels = lanes.map((val, i) =>
        store.acquireAggregateInput(def.id, port.key, val, i, port.type, usedUniforms),
      )
      if (matrixSize(port.type)) {
        map.set(port.key, matrixCtors[port.type as MatrixType](...channels))
      } else {
        map.set(port.key, vectorCtors[port.type as VectorType](...channels))
      }
    }
  }
  return map
}

/** 创建多通道共享记忆化的 TSL 编译会话（供 `mrtOutput` 一次性求值所有渲染目标附件）。 */
export function createTslSession(
  source: Graph | GraphIndex,
  store: UniformStore,
  coord: Node<'vec2'>,
  seconds: Node<'float'>,
  usedUniforms?: Set<string>,
  stage: EvalStage = 'fragment',
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  materialDefs?: MaterialDefinitions,
  vertexProbe?: VertexProbeContext,
  activeAggregate?: AggregateNodeDef | null,
): CompileSession<Node> {
  const ops = createTslOps(
    store,
    coord,
    usedUniforms,
    stage,
    assets,
    envSampler,
    undefined,
    materialDefs,
    vertexProbe,
  )
  if (activeAggregate) {
    const previewInputs = buildAggregatePreviewInputs(activeAggregate, store, coord, stage, undefined, usedUniforms)
    return createCompileSession(source, ops, vec2(0, 0), float(0), {
      pureContext: true,
      aggregateInputs: previewInputs,
    })
  }
  return createCompileSession(source, ops, coord, seconds)
}

/** 以任意目标节点（及可选输出端口）为终点构建共享 TSL 表达式节点。 */
export function buildExpression(
  source: Graph | GraphIndex,
  targetId: string,
  store: UniformStore,
  coord: Node<'vec2'>,
  seconds: Node<'float'>,
  usedUniforms?: Set<string>,
  targetOutput?: string,
  stage: EvalStage = 'fragment',
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  sphereFrame?: AnalyticThumbSphere,
  materialDefs?: MaterialDefinitions,
  activeAggregate?: AggregateNodeDef | null,
): Node {
  const effectiveCoord = sphereFrame ? sphereFrame.uv : coord
  const ops = createTslOps(store, effectiveCoord, usedUniforms, stage, assets, envSampler, sphereFrame, materialDefs)
  if (activeAggregate) {
    const previewInputs = buildAggregatePreviewInputs(
      activeAggregate,
      store,
      effectiveCoord,
      stage,
      sphereFrame,
      usedUniforms,
    )
    return compileGraph(source, targetId, ops, vec2(0, 0), float(0), targetOutput, {
      pureContext: true,
      aggregateInputs: previewInputs,
    })
  }
  return compileGraph(source, targetId, ops, effectiveCoord, seconds, targetOutput)
}
