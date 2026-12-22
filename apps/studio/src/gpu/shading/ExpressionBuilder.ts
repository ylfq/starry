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
  div,
  dot,
  element,
  float,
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
  normalizeVaryingOptions,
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
} from '../../graph'
import {
  isScalarType,
  laneCount,
  laneType,
  matrixSize,
  type MathType,
  type MatrixType,
  type ScalarType,
  type VectorType,
} from '../../math'
import type { TextureAssetStore } from '../assets/TextureAssetStore'
import type { UniformStore } from '../core/UniformStore'
import type { EvalStage } from '../types'
import type { AnalyticThumbSphere } from './AnalyticThumbSphere'
import { evaluateMaterialShade, type EnvPmremSampler } from './MaterialLighting'
import { gpuIntrinsic, gpuMath } from './MathOps'
import { dpdxFineFloat, dpdyFineFloat } from './ThreeBsdfPort'

/** 顶点阶段局部坐标采样覆写上下文（供切平面微差分变形法线求解注入偏移采样点并抑制重复 Varying 声明）。 */
export interface VertexProbeContext {
  readonly positionLocal: Node<'vec3'>
  readonly isDerivativeProbe?: boolean | undefined
}

type NodeCtor = (...args: Node[]) => Node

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

const matrixCtors: Record<MatrixType, NodeCtor> = {
  mat2: mat2 as unknown as NodeCtor,
  mat3: mat3 as unknown as NodeCtor,
  mat4: mat4 as unknown as NodeCtor,
}

const scalarCasts: Record<ScalarType, (node: Node) => Node> = {
  scalar: float as unknown as (node: Node) => Node,
  int: int as unknown as (node: Node) => Node,
  uint: uint as unknown as (node: Node) => Node,
  bool: bool as unknown as (node: Node) => Node,
}

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const asNode = (v: Node | number): Node => (typeof v === 'number' ? float(v) : v)
const binary = (op: (a: Node, b: Node) => Node) => (a: Node | number, b: Node | number) => op(asNode(a), asNode(b))
const unary = (op: (a: Node) => Node) => (a: Node | number) => op(asNode(a))
const selectOf = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const remapOf = remap as unknown as (v: Node, iLo: Node, iHi: Node, oLo: Node, oHi: Node) => Node
const remapClampOf = remapClamp as unknown as (v: Node, iLo: Node, iHi: Node, oLo: Node, oHi: Node) => Node
const packNormalOf = packNormalToRGB as unknown as (n: Node) => Node
const unpackNormalOf = unpackRGBToNormal as unknown as (rgb: Node) => Node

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

/** 在 TSL 节点图上执行类型转换（标量扩维、标量族互转与方阵保形），确保编译期类型严格匹配。 */
function castValue(value: Node, from: MathType, to: MathType): Node {
  if (from === to) return value
  const fromWidth = laneCount(from)
  const toWidth = laneCount(to)
  const fromScalar = laneType(from)
  const toScalar = laneType(to)
  if (fromWidth === 1 && toWidth === 1) return scalarCasts[toScalar](value)
  if (fromWidth === 1 && toWidth >= 2) {
    const lane = fromScalar === toScalar ? value : scalarCasts[toScalar](value)
    return vectorCtors[to as VectorType](lane)
  }
  if (fromWidth === toWidth && toWidth >= 2 && !matrixSize(from) && !matrixSize(to)) {
    return vectorCtors[to as VectorType](value)
  }
  return value
}

function zeroValue(type: MathType): Node {
  const mSize = matrixSize(type)
  if (mSize) return matrixCtors[type as MatrixType](...Array<Node>(mSize * mSize).fill(float(0)))
  if (laneCount(type) === 1) return zeroScalar(laneType(type))
  return vectorCtors[type as VectorType](zeroScalar(laneType(type)))
}

/** 将一组标量通道节点装配为对应 `MathType`（标量、向量或方阵）。 */
function assembleUniformChannels(type: MathType, channels: readonly Node[]): Node {
  if (isScalarType(type)) return channels[0]!
  if (matrixSize(type)) return matrixCtors[type as MatrixType](...channels)
  return vectorCtors[type as VectorType](...channels)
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

/** Compute 与解析球体缩略图共享的静止相机/单位模型回退表。 */
/** 在 2D 平面/离屏烘焙等无真实 3D 网格场景中，为内置模型/相机矩阵 Uniform 提供稳定静态回退值。 */
function resolveStaticModelCameraUniform(name: string, cameraPos: Node): Node | null {
  switch (name) {
    case 'cameraPosition':
      return cameraPos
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
      return null
  }
}

/** 解析内置默认 `Uniform`（确保 `Uniform` 节点与所有具名便捷节点共用完全一致的底层数据源与阶段回退规则）。 */
/** 解析 `builtin:uni:*`（Three.js 原生矩阵/相机/时间）或用户自定义材质级 Uniform 节点引用。 */
function resolveBuiltinUniform(
  name: string,
  stage: EvalStage,
  sphereFrame: AnalyticThumbSphere | undefined,
  seconds: Node<'float'>,
): Node {
  if (name === 'time') return seconds
  if (stage === 'compute') {
    if (name === 'deltaTime') return float(1 / 60)
    if (name === 'frameId') return uint(0)
    if (name === 'screenSize') return vec2(1024, 1024)
    if (name === 'screenDPR') return float(1)
    if (name === 'viewport') return vec4(0, 0, 1024, 1024)
    return resolveStaticModelCameraUniform(name, vec3(0, 0.35, 3.2)) ?? vec3(0, 0, 0)
  }

  if (sphereFrame) {
    const staticVal = resolveStaticModelCameraUniform(name, vec3(0, 0, 3.15))
    if (staticVal) return staticVal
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
/** 解析几何内建量（UV、时间、位置、法线、切线、顶点色、索引、正背面），并按需处理 2D 缩略图与解析球回退。 */
function resolveBuiltin(
  kind: ShaderBuiltin,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
  vertexPosOverride?: Node<'vec3'>,
): Node {
  if (stage === 'compute' || sphereFrame) {
    switch (kind) {
      case 'frontFacing':
        return bool(true)
      case 'vertexIndex':
      case 'instanceIndex':
        return uint(0)
      case 'vertexColor':
        return vec3(1, 1, 1)
      case 'vertexAlpha':
        return float(1)
      case 'pointUV':
        return sphereFrame ? sphereFrame.uv : vec2(0.5, 0.5)
      case 'positionLocal':
      case 'positionWorld':
        return sphereFrame ? sphereFrame.position : vec3(0, 0, 0)
      case 'normalLocal':
      case 'normalWorld':
        return sphereFrame ? sphereFrame.normal : vec3(0, 0, 1)
      case 'viewDirectionView':
        return sphereFrame ? sphereFrame.viewDir : vec3(0, 0, 1)
      case 'tangentLocal':
        return sphereFrame ? sphereFrame.tangent : vec3(1, 0, 0)
      case 'bitangentLocal':
        return sphereFrame ? sphereFrame.bitangent : vec3(0, 1, 0)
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
/** 构建本地位图或内置测试贴图采样节点（自动完成 sRGB 线性化、平铺/镜像包裹与缺失资产占位回退）。 */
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

  const nrm = sphereFrame ? sphereFrame.normal : normalWorld
  const pos = sphereFrame ? sphereFrame.position : positionWorld
  const an = abs(nrm)
  const wx = pow(an.x.max(0.0001), float(4))
  const wy = pow(an.y.max(0.0001), float(4))
  const wz = pow(an.z.max(0.0001), float(4))
  const wSum = wx.add(wy).add(wz).max(0.0001)

  const sx = texture(tex, vec2(pos.z, pos.y).mul(0.5).add(0.5))
  const sy = texture(tex, vec2(pos.x, pos.z).mul(0.5).add(0.5))
  const sz = texture(tex, vec2(pos.x, pos.y).mul(0.5).add(0.5))
  const blended = new VarNode(
    sx.mul(wx.div(wSum)).add(sy.mul(wy.div(wSum))).add(sz.mul(wz.div(wSum))),
    null,
    true,
  )
  return { color: split(blended, 'xyz'), alpha: split(blended, 'w') }
}

/** 构造面向指定求值阶段的 TSL `ShaderOps<Node>` 实例。 */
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
  const allowDerivatives = stage === 'fragment' || stage === 'thumbnail-plane' || stage === 'thumbnail-sphere'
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
    abs: absOp,
    sin: unary(sin as unknown as (a: Node) => Node),
    cos: unary(cos as unknown as (a: Node) => Node),
    radians: unary(radians as unknown as (a: Node) => Node),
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
      const channels = isScalarType(type)
        ? [store.acquireMaterialUniform(def.id, lanes[0] ?? 0, undefined, type, usedUniforms)]
        : lanes.map((val, i) => store.acquireMaterialUniform(def.id, val, i, type, usedUniforms))
      return assembleUniformChannels(type, channels)
    },
    varying: (value, type, rawName, interpolation, sampling) => {
      if (stage === 'compute' || sphereFrame !== undefined || vertexProbe?.isDerivativeProbe) return value
      const trimmed = rawName.trim()
      const safeName = trimmed ? sanitizeShaderIdent(trimmed, 'v_custom') : undefined
      const vNode = varying(value, safeName)
      const norm = normalizeVaryingOptions(type, interpolation, sampling)
      if (!norm.isDefault) {
        vNode.setInterpolation(
          norm.type as InterpolationSamplingType,
          (norm.sampling ?? undefined) as InterpolationSamplingMode | undefined,
        )
      }
      return vNode
    },
    attribute: (refId, type) => {
      if (!refId) return zeroValue(type)
      const def = resolveAttributeDef(refId, materialDefs?.attributes)
      if (!def || def.type !== type) return zeroValue(type)
      const safeName = sanitizeShaderIdent(def.name, '')
      if (!safeName) return zeroValue(type)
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
    dpdx: v => (allowDerivatives ? dpdxFineFloat(asNode(v)) : mulOp(v, 0)),
    dpdy: v => (allowDerivatives ? dpdyFineFloat(asNode(v)) : mulOp(v, 0)),
    sampleTexture: (assetId, uvNode, options) =>
      buildTextureSample(assets, assetId, uvNode, options, stage, sphereFrame),
    parallaxUV: (uvNode, heightNode, depthNode) => {
      if (!allowDerivatives) return asNode(uvNode)
      const viewXY = sphereFrame
        ? vec2(sphereFrame.viewDir.dot(sphereFrame.tangent), sphereFrame.viewDir.dot(sphereFrame.bitangent))
        : vectorCtors.uv(split(parallaxDirection, 'x'), split(parallaxDirection, 'y'))
      return subOp(uvNode, mulOp(viewXY, mulOp(subOp(heightNode, 0.5), depthNode)))
    },
    shadeMaterial: spec => evaluateMaterialShade(spec, stage, envSampler, sphereFrame),
  }
  return ops
}

/** 为独立编辑的聚合节点预览测试台构建 `aggregateInput` 实参表。 */
/** 为独立自定义聚合节点编辑态构造可视化测试台输入（将首路 UV/颜色/标量端口映射到交互测试信号）。 */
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
    const channels = isScalarType(port.type)
      ? [store.acquireAggregateInput(def.id, port.key, lanes[0] ?? 0, undefined, port.type, usedUniforms)]
      : lanes.map((val, i) => store.acquireAggregateInput(def.id, port.key, val, i, port.type, usedUniforms))
    map.set(port.key, assembleUniformChannels(port.type, channels))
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
