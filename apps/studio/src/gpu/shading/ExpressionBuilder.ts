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
  cubeTexture,
  deltaTime,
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
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  radians,
  reflect,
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
  texture3D,
  texture3DLevel,
  texture3DLoad,
  textureBicubicLevel,
  textureLevel,
  textureLoad,
  textureSize,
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
  type CubeTexture,
  type Data3DTexture,
  type DataArrayTexture,
  type InterpolationSamplingMode,
  type InterpolationSamplingType,
  type Node,
  type Texture,
} from 'three/webgpu'
import {
  compileGraph,
  createCompileSession,
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureAssetFor,
  defaultTextureColorSpaceFor,
  findBuiltinUniformDef,
  isTextureColorSpace,
  isTextureFilterMode,
  isTexturePortType,
  isTextureUniformType,
  isTextureWrapMode,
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
  type PortType,
  type ShaderBuiltin,
  type ShaderOps,
  type ShaderTextureType,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureSampleRequest,
  type TextureSampleResult,
  type TextureSizeResult,
  type TextureWrapMode,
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
function castValue(value: Node, from: PortType, to: PortType): Node {
  if (from === to || isTexturePortType(from) || isTexturePortType(to)) return value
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

function zeroValue(type: PortType): Node {
  if (isTexturePortType(type)) return vec4(0.5, 0.5, 0.5, 1)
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
      return positionLocal
    case 'positionWorld':
      if (vertexPosOverride) return modelWorldMatrix.mul(vec4(vertexPosOverride, float(1))).xyz
      return stage === 'vertex' ? modelWorldMatrix.mul(vec4(positionLocal, float(1))).xyz : positionWorld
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

interface BoundTextureHandle {
  readonly texture: Texture
  readonly type: ShaderTextureType
}

/** 将 2D UV 映射为单位球面等距方向（用于立方体贴图在 2D 平面卡片缩略图上的全景预览）。 */
function equirectDirFromUV(uvNode: Node<'vec2'>): Node<'vec3'> {
  const u = split(uvNode, 'x') as Node<'float'>
  const v = split(uvNode, 'y') as Node<'float'>
  const phi = u.mul(float(Math.PI * 2)).sub(float(Math.PI))
  const theta = float(1).sub(v).mul(float(Math.PI))
  const sinT = (sin as unknown as (a: Node) => Node<'float'>)(theta)
  const cosT = (cos as unknown as (a: Node) => Node<'float'>)(theta)
  const cosP = (cos as unknown as (a: Node) => Node<'float'>)(phi)
  const sinP = (sin as unknown as (a: Node) => Node<'float'>)(phi)
  return vec3(cosP.mul(sinT), cosT, sinP.mul(sinT)) as Node<'vec3'>
}

/** 构造未连线时立方体贴图的默认 3D 采样方向（2D 缩略图取全景方向，3D/球体取世界反射方向）。 */
function defaultCubeDirection(
  coord: Node<'vec2'>,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
): Node<'vec3'> {
  if (stage === 'thumbnail-plane') return equirectDirFromUV(coord)
  if (sphereFrame) {
    return (reflect as unknown as (i: Node, n: Node) => Node<'vec3'>)(
      sphereFrame.viewDir.negate(),
      sphereFrame.normal,
    )
  }
  const incident = positionWorld.sub(cameraPosition).normalize()
  return (reflect as unknown as (i: Node, n: Node) => Node<'vec3'>)(incident, normalWorld.normalize())
}

/** 构造未连线时三维体纹理的默认 UVW 坐标（2D 缩略图取中层切片，3D/球体按局部坐标映射到 [0, 1]³）。 */
function defaultVolumeUVW(
  coord: Node<'vec2'>,
  stage: EvalStage,
  sphereFrame?: AnalyticThumbSphere,
  vertexPosOverride?: Node<'vec3'>,
): Node<'vec3'> {
  if (stage === 'thumbnail-plane') {
    const ux = split(coord, 'x') as Node<'float'>
    const uy = split(coord, 'y') as Node<'float'>
    return vec3(ux, uy, float(0.5)) as Node<'vec3'>
  }
  if (sphereFrame) return sphereFrame.position.mul(0.5).add(0.5) as Node<'vec3'>
  const pos = vertexPosOverride ?? positionLocal
  return pos.mul(0.5).add(0.5) as Node<'vec3'>
}

const intOf = int as unknown as (v: Node | number) => Node
const maxOf = max as unknown as (a: Node, b: Node) => Node
const floorOf = floor as unknown as (a: Node) => Node
const mulOf = mul as unknown as (a: Node, b: Node) => Node
const subOf = sub as unknown as (a: Node, b: Node) => Node
const clampOf = clamp as unknown as (v: Node, lo: Node, hi: Node) => Node
const vec2Of = vec2 as unknown as (...args: Node[]) => Node
const ivec2Of = ivec2 as unknown as (...args: Node[]) => Node
const ivec3Of = ivec3 as unknown as (...args: Node[]) => Node

/** 将数组层索引安全钳制到合法范围 `[0, depth - 1]`，防止滑块或表达式越界触发未定义采样。 */
function safeArrayLayer(tex: Texture, layerNode: Node | undefined): Node {
  const depth = Math.max(1, Number((tex as DataArrayTexture).image?.depth ?? 1))
  const raw = layerNode ? intOf(layerNode) : int(0)
  return clampOf(raw, int(0), int(depth - 1))
}

/** 对已解析的任意 Three.js 纹理执行多类型 × 多模式统一采样。 */
function sampleThreeTexture(
  handle: BoundTextureHandle | null,
  req: TextureSampleRequest<Node>,
  fallbackUv: Node<'vec2'>,
  stage: EvalStage,
  allowDerivatives: boolean,
  sphereFrame?: AnalyticThumbSphere,
  vertexPosOverride?: Node<'vec3'>,
): TextureSampleResult<Node> {
  if (!handle || stage === 'compute') {
    return { color: vec3(0.5, 0.5, 0.5), alpha: float(1) }
  }
  const tex = handle.texture
  const texType = handle.type
  const mode = req.mode

  const finish = (sampledNode: Node): TextureSampleResult<Node> => {
    const v = new VarNode(sampledNode, null, true)
    return { color: split(v, 'xyz'), alpha: split(v, 'w') }
  }

  // ── 1. 立方体贴图（texture_cube<f32>） ──
  if (texType === 'textureCube') {
    const cubeTex = tex as CubeTexture
    const dir = req.coord ?? defaultCubeDirection(fallbackUv, stage, sphereFrame)
    if (mode === 'level') {
      return finish(cubeTexture(cubeTex, dir, maxOf(float(0), req.lod ?? float(0))))
    }
    if (mode === 'bias') {
      if (!allowDerivatives) return finish(cubeTexture(cubeTex, dir, float(0)))
      return finish(cubeTexture(cubeTex, dir).bias(req.bias ?? float(0)))
    }
    return finish(cubeTexture(cubeTex, dir))
  }

  // ── 2. 三维体纹理（texture_3d<f32>） ──
  if (texType === 'texture3d') {
    const volTex = tex as Data3DTexture
    const uvw = req.coord ?? defaultVolumeUVW(fallbackUv, stage, sphereFrame, vertexPosOverride)
    if (mode === 'level') {
      return finish(texture3DLevel(volTex, uvw, maxOf(float(0), req.lod ?? float(0))))
    }
    if (mode === 'bias') {
      if (!allowDerivatives) return finish(texture3DLevel(volTex, uvw, float(0)))
      return finish(texture3D(volTex, uvw).bias(req.bias ?? float(0)))
    }
    if (mode === 'load') {
      const img = volTex.image
      const w = Math.max(1, Number(img?.width ?? 1))
      const h = Math.max(1, Number(img?.height ?? 1))
      const d = Math.max(1, Number(img?.depth ?? 1))
      const lodInt = intOf(maxOf(float(0), floorOf(req.lod ?? float(0))))
      const texelCoord =
        req.texel ??
        ivec3Of(
          clampOf(
            floorOf(mulOf(uvw, vec3(w, h, d))),
            vec3(0, 0, 0),
            vec3(w - 1, h - 1, d - 1),
          ),
        )
      return finish(texture3DLoad(volTex, texelCoord, lodInt))
    }
    return finish(texture3D(volTex, uvw))
  }

  // ── 3. 二维纹理（texture_2d）与二维纹理数组（texture_2d_array） ──
  const isArray = texType === 'texture2dArray'
  const layer = isArray ? safeArrayLayer(tex, req.layer) : null
  const uvNode = req.coord ?? fallbackUv

  if (mode === 'triplanar') {
    const nrm = sphereFrame ? sphereFrame.normal : normalWorld
    const pos = sphereFrame ? sphereFrame.position : positionWorld
    const an = abs(nrm)
    const wx = pow(an.x.max(0.0001), float(4))
    const wy = pow(an.y.max(0.0001), float(4))
    const wz = pow(an.z.max(0.0001), float(4))
    const wSum = wx.add(wy).add(wz).max(0.0001)
    const samplePlane = (p: Node) => (layer ? texture(tex, p).depth(layer) : texture(tex, p))
    const sx = samplePlane(vec2(pos.z, pos.y).mul(0.5).add(0.5))
    const sy = samplePlane(vec2(pos.x, pos.z).mul(0.5).add(0.5))
    const sz = samplePlane(vec2(pos.x, pos.y).mul(0.5).add(0.5))
    return finish(sx.mul(wx.div(wSum)).add(sy.mul(wy.div(wSum))).add(sz.mul(wz.div(wSum))))
  }

  if (mode === 'level') {
    const lodVal = maxOf(float(0), req.lod ?? float(0))
    const node = layer ? texture(tex, uvNode).depth(layer).level(lodVal) : textureLevel(tex, uvNode, lodVal)
    return finish(node)
  }

  if (mode === 'bias') {
    if (!allowDerivatives) {
      const fallback = layer ? texture(tex, uvNode).depth(layer).level(float(0)) : textureLevel(tex, uvNode, float(0))
      return finish(fallback)
    }
    const base = layer ? texture(tex, uvNode).depth(layer) : texture(tex, uvNode)
    return finish(base.bias(req.bias ?? float(0)))
  }

  if (mode === 'grad') {
    if (!allowDerivatives) {
      const fallback = layer ? texture(tex, uvNode).depth(layer).level(float(0)) : textureLevel(tex, uvNode, float(0))
      return finish(fallback)
    }
    const ddxNode =
      req.ddx ?? vec2Of(dpdxFineFloat(split(uvNode, 'x')), dpdxFineFloat(split(uvNode, 'y')))
    const ddyNode =
      req.ddy ?? vec2Of(dpdyFineFloat(split(uvNode, 'x')), dpdyFineFloat(split(uvNode, 'y')))
    const base = layer ? texture(tex, uvNode).depth(layer) : texture(tex, uvNode)
    return finish(base.grad(ddxNode, ddyNode))
  }

  if (mode === 'load') {
    const lodInt = intOf(maxOf(float(0), floorOf(req.lod ?? float(0))))
    let texelCoord = req.texel
    if (!texelCoord) {
      const dims = vec2Of(textureSize(texture(tex), lodInt))
      texelCoord = ivec2Of(
        clampOf(
          floorOf(mulOf(uvNode, dims)),
          vec2(0, 0),
          subOf(dims, vec2(1, 1)),
        ),
      )
    }
    const loaded = textureLoad(tex, texelCoord, lodInt)
    return finish(layer ? loaded.depth(layer) : loaded)
  }

  if (mode === 'bicubic' && !isArray) {
    const lodVal = maxOf(float(0), req.lod ?? float(0))
    return finish(textureBicubicLevel(texture(tex, uvNode), lodVal))
  }

  return finish(layer ? texture(tex, uvNode).depth(layer) : texture(tex, uvNode))
}

/** 查询已解析纹理在指定 Mip 层级下的像素维度（及 3D 深度 / 数组层数）。 */
function queryThreeTextureSize(
  handle: BoundTextureHandle | null,
  textureType: ShaderTextureType,
  lodNode: Node,
  stage: EvalStage,
): TextureSizeResult<Node> {
  if (!handle || stage === 'compute') {
    if (textureType === 'texture3d') {
      return { size: uvec3(1, 1, 1), width: uint(1), height: uint(1), depth: uint(1) }
    }
    if (textureType === 'texture2dArray') {
      return { size: uvec2(1, 1), width: uint(1), height: uint(1), layers: uint(1) }
    }
    return { size: uvec2(1, 1), width: uint(1), height: uint(1) }
  }

  const tex = handle.texture
  if (textureType === 'texture3d') {
    const img = (tex as Data3DTexture).image
    const w = Math.max(1, Number(img?.width ?? 1))
    const h = Math.max(1, Number(img?.height ?? 1))
    const d = Math.max(1, Number(img?.depth ?? 1))
    const size = uvec3(w, h, d)
    return { size, width: uint(w), height: uint(h), depth: uint(d) }
  }

  const baseTexNode =
    textureType === 'textureCube' ? cubeTexture(tex as CubeTexture) : texture(tex)
  const sz = new VarNode(textureSize(baseTexNode, intOf(lodNode)), null, true)
  const width = split(sz, 'x')
  const height = split(sz, 'y')
  if (textureType === 'texture2dArray') {
    const depth = Math.max(1, Number((tex as DataArrayTexture).image?.depth ?? 1))
    return { size: sz, width, height, layers: uint(depth) }
  }
  return { size: sz, width, height }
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
  /** 追踪流经节点图（含中继点透传）的纹理句柄对应的底层 Three.js `Texture` 实例与种类。 */
  const textureHandles = new WeakMap<Node, BoundTextureHandle | null>()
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
    zero: type => {
      const node = zeroValue(type)
      if (isTexturePortType(type)) textureHandles.set(node, null)
      return node
    },
    let: value => (textureHandles.has(value) ? value : new VarNode(value, null, true)),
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
      if (!def || isTextureUniformType(def.type) || def.type !== type) return zeroValue(type)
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
    textureUniform: (refId, type) => {
      const def = materialDefs?.uniforms?.find(u => u.id === refId && u.type === type)
      if (!def || !assets || stage === 'compute') {
        const fallback = vec4(0.5, 0.5, 0.5, 1) as unknown as Node
        textureHandles.set(fallback, null)
        return fallback
      }
      const assetId =
        typeof def.value === 'string' && def.value.trim() ? def.value : defaultTextureAssetFor(type)
      const colorSpace: TextureColorSpace = isTextureColorSpace(def.colorSpace)
        ? def.colorSpace
        : defaultTextureColorSpaceFor(type)
      const wrap: TextureWrapMode = isTextureWrapMode(def.wrap) ? def.wrap : DEFAULT_TEXTURE_WRAP
      const filter: TextureFilterMode = isTextureFilterMode(def.filter)
        ? def.filter
        : DEFAULT_TEXTURE_FILTER
      const tex = assets.acquire(assetId, wrap, colorSpace, type, filter)

      // 构造默认可视化预览令牌节点，供自定义输入节点卡片缩略图直接展示，同时在 WeakMap 注册原始纹理句柄供下游采样节点复用
      let token: Node
      if (type === 'textureCube') {
        const dir = defaultCubeDirection(coord, stage, sphereFrame)
        token = cubeTexture(tex as CubeTexture, dir) as unknown as Node
      } else if (type === 'texture3d') {
        const uvw = defaultVolumeUVW(coord, stage, sphereFrame, vertexProbe?.positionLocal)
        token = texture3D(tex as Data3DTexture, uvw) as unknown as Node
      } else if (type === 'texture2dArray') {
        token = texture(tex, coord).depth(int(0)) as unknown as Node
      } else {
        token = texture(tex, coord) as unknown as Node
      }
      textureHandles.set(token, { texture: tex, type })
      return token
    },
    sampleTexture: request => {
      const handle = textureHandles.get(request.texture) ?? null
      return sampleThreeTexture(
        handle,
        request,
        coord,
        stage,
        allowDerivatives,
        sphereFrame,
        vertexProbe?.positionLocal,
      )
    },
    textureSize: (texNode, textureType, lodNode) => {
      const handle = textureHandles.get(texNode) ?? null
      return queryThreeTextureSize(handle, textureType, lodNode, stage)
    },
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
