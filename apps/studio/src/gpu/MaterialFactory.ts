/**
 * 着色器预览材质、多渲染目标（MRT）视窗材质、聚合节点运算预览材质与硬件单遍多附件离屏烘焙材质工厂。
 * 同时支持：
 * 1. 任意纯运算/聚合/材质节点的 2D 平面或解析球面卡片缩略图材质；
 * 2. 独立编辑自定义聚合节点时的 `aggregateOutput` 多端口运算预览与离屏烘焙；
 * 3. 常规 `materialOutput` 与 `mrtOutput` 多渲染目标三维材质输出（支持 Target 0..3 单目标检视、2×2 四宫格同屏检视及硬件 MRT 单遍烘焙）。
 */

import {
  abs,
  cameraProjectionMatrixInverse,
  element,
  faceDirection,
  float,
  length,
  max,
  mix,
  mrt,
  normalFlat,
  normalLocal,
  normalView,
  positionGeometry,
  screenUV,
  select,
  split,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  transformNormalToView,
  uint,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import {
  BackSide,
  DoubleSide,
  FrontSide,
  MeshBasicNodeMaterial,
  VarNode,
  type Node,
  type NodeMaterial,
  type Side,
  type UniformNode,
} from 'three/webgpu'
import {
  AGGREGATE_OUTPUT_KIND,
  definitionOf,
  isMaterialOutputKind,
  nodeSignature,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type GraphIndex,
  type MaterialDefinitions,
  type NodeInputs,
  type ThumbShape,
} from '../graph'
import { laneCount, laneType, matrixSize, type MathType } from '../math'
import { buildAnalyticThumbSphere, compositeAnalyticSphereThumb } from './AnalyticThumbSphere'
import { buildExpression, createTslSession, type EvalStage } from './ExpressionBuilder'
import type { PreviewChannel } from './GPUContext'
import type { EnvPmremSampler } from './MaterialLighting'
import type { TextureAssetStore } from './TextureAssetStore'
import type { UniformStore } from './UniformStore'

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const selectNode = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const floatOf = float as unknown as (value: Node) => Node<'float'>
const vec2Of = vec2 as unknown as (...args: Node[]) => Node<'vec2'>
const vec3Of = vec3 as unknown as (...args: Node[]) => Node<'vec3'>

/** 支持单张 PNG 导出的 MRT 渲染目标或聚合节点输出通道标识。 */
export type BakeChannel = 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'aggregate'

/** 硬件单遍 MRT 烘焙的单个渲染目标附件描述。 */
export interface MrtBakeTargetSpec {
  readonly portKey: 'color' | 'mrt1' | 'mrt2' | 'mrt3'
  readonly mrtName: 'output' | 'mrt1' | 'mrt2' | 'mrt3'
  readonly suffix: string
  readonly space: 'linear' | 'srgb'
}

/** 按统一可视化规则将任意原生节点值转为 RGB：标量灰度显示，二维补零，四维取前三，方阵取前三元素。 */
export function valueToRGB(
  value: Node,
  node: { kind: string; signature?: string | undefined } | undefined,
  explicitType?: MathType | undefined,
): Node<'vec3'> {
  const sig = node ? nodeSignature(node) : undefined
  const def = node ? definitionOf(node.kind) : undefined
  const previewType: MathType = explicitType ?? sig?.previewType ?? def?.previewType ?? sig?.output ?? 'color'
  const mSize = matrixSize(previewType)
  if (mSize === 2) {
    const m = new VarNode(value, null, true)
    const c0 = matColumn(m, uint(0))
    const c1 = matColumn(m, uint(1))
    return vec3Of(split(c0, 'x'), split(c0, 'y'), split(c1, 'x'))
  }
  if (mSize === 3) return matColumn(value, uint(0)) as Node<'vec3'>
  if (mSize === 4) return split(matColumn(value, uint(0)), 'xyz') as Node<'vec3'>

  const family = laneType(previewType)
  const width = laneCount(previewType)
  if (width === 1) {
    const gray = family === 'bool' ? selectNode(value, float(1), float(0)) : floatOf(value)
    return vec3Of(gray)
  }
  if (width === 2) {
    const xy =
      family === 'scalar' ? value : family === 'bool' ? selectNode(value, vec2(1), vec2(0)) : vec2Of(value)
    return vec3Of(xy, float(0))
  }
  const xyz = width === 4 ? split(value, 'xyz') : value
  if (family === 'scalar') return xyz as Node<'vec3'>
  if (family === 'bool') return selectNode(xyz, vec3(1), vec3(0)) as Node<'vec3'>
  return vec3Of(xyz)
}

/** 经典纹理输出节点在球体预览时的柔和假定向光因子。 */
function dotLight(): Node<'float'> {
  return normalView.dot(vec3(-0.43, 0.56, 0.71)).max(0).mul(0.72).add(0.36)
}

function resolveSide(raw: unknown): Side {
  if (raw === 'double') return DoubleSide
  if (raw === 'back') return BackSide
  return FrontSide
}

function applyAlphaSettings(mat: NodeMaterial, alphaMode: string, inputs: NodeInputs<Node>): void {
  if (alphaMode === 'blend') {
    mat.transparent = true
    mat.depthWrite = false
    mat.opacityNode = floatOf(inputs.scalar('opacity')).clamp()
  } else if (alphaMode === 'mask') {
    mat.transparent = false
    mat.opacityNode = floatOf(inputs.scalar('opacity')).clamp()
    mat.alphaTestNode = floatOf(inputs.scalar('alphaCutoff')).clamp()
  } else {
    mat.transparent = false
  }
}

/**
 * 将辅助 MRT 附件值转换为 `NoToneMapping` 画布显示所需的线性颜色节点：
 * - `'linear'`（原始数据 `[0, 1]`，如法线/粗糙度/遮罩/渐变色）：经 `sRGBTransferEOTF` 抵消终端输出 OETF，保证屏幕像素 1:1 对应原始数值；
 * - `'srgb'`（线性 HDR 光照 AOV）：经 Reinhard 色调压缩后保持线性空间，由终端输出 OETF 自动编码为 sRGB 显示。
 */
function encodeMrtForDisplay(raw: Node<'vec3'>, space: 'linear' | 'srgb'): Node<'vec3'> {
  if (space === 'srgb') {
    const pos = raw.max(0)
    return pos.div(pos.add(vec3(1)))
  }
  return sRGBTransferEOTF(raw.clamp(0, 1)) as Node<'vec3'>
}

/**
 * 将 MRT 附件值编码为写入 `RGBA8`（`NoColorSpace`）离屏 `RenderTarget` 的 `[0, 1]` 字节值：
 * - `'linear'`：直接裁剪至 `[0, 1]` 写出原始线性数据；
 * - `'srgb'`：对线性 HDR 颜色做 Reinhard 色调压缩并经 `sRGBTransferOETF` 编码为标准 sRGB PNG 字节。
 */
function encodeMrtForBake(raw: Node<'vec3'>, space: 'linear' | 'srgb'): Node<'vec3'> {
  if (space === 'srgb') {
    const pos = raw.max(0)
    const compressed = pos.div(pos.add(vec3(1)))
    return (sRGBTransferOETF(compressed) as Node<'vec3'>).clamp(0, 1)
  }
  return raw.clamp(0, 1)
}

function findVertexOutputNode(source: Graph | GraphIndex): GNode | undefined {
  if ('incoming' in source) {
    for (const node of source.nodes.values()) {
      if (node.kind === 'vertexOutput') return node
    }
    return undefined
  }
  return source.nodes.find(n => n.kind === 'vertexOutput')
}

function hasIncomingPort(source: Graph | GraphIndex, nodeId: string, portKey: string): boolean {
  return 'incoming' in source
    ? Boolean(source.incoming.get(nodeId)?.has(portKey))
    : source.edges.some(e => e.to === nodeId && e.input === portKey)
}

function unprojectClipToView(clip4: Node<'vec4'>): Node<'vec3'> {
  const v4 = new VarNode(cameraProjectionMatrixInverse.mul(clip4), null, true)
  const w = split(v4, 'w') as Node<'float'>
  const fallbackW = selectNode(w.lessThan(0), float(-1e-6), float(1e-6))
  const safeW = selectNode(abs(w).lessThan(1e-6), fallbackW, w) as Node<'float'>
  return (split(v4, 'xyz') as Node<'vec3'>).div(safeW)
}

/**
 * 将独立 `vertexOutput` 顶点输出节点（仅裁剪空间 `clipPosition`）以及向后兼容的片元终点 `displacement` 端口联合编译至材质的 Vertex 阶段：
 * 严格在独立的 `'vertex'` 编译会话中求值，并在裁剪空间变形或法线置换后自动通过切平面雅可比微差分同步重算变形法线。
 */
function applyVertexStageOutputs(
  source: Graph | GraphIndex,
  fragTarget: GNode | undefined,
  mat: NodeMaterial,
  store: UniformStore,
  usedUniforms: Set<string>,
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  materialDefs?: MaterialDefinitions,
): void {
  const vertexTarget = findVertexOutputNode(source)
  const hasClipPort = Boolean(vertexTarget && hasIncomingPort(source, vertexTarget.id, 'clipPosition'))
  const hasFragDisp = Boolean(
    !hasClipPort &&
      fragTarget &&
      isMaterialOutputKind(fragTarget.kind) &&
      hasIncomingPort(source, fragTarget.id, 'displacement'),
  )
  if (!hasClipPort && !hasFragDisp) return

  const normalMode = String(vertexTarget?.params.normalMode ?? 'smooth')
  const p0 = new VarNode(positionGeometry, null, true) as unknown as Node<'vec3'>

  if (hasClipPort && vertexTarget) {
    const evalClipSample = (posSample: Node<'vec3'>, isProbe: boolean): Node<'vec4'> | null => {
      const session = createTslSession(
        source,
        store,
        uv(),
        store.seconds,
        usedUniforms,
        'vertex',
        assets,
        envSampler,
        materialDefs,
        { positionLocal: posSample, isDerivativeProbe: isProbe },
      )
      const vInputs = session.createNodeInputs(vertexTarget.id)
      if (!vInputs) return null
      return new VarNode(vInputs.input('clipPosition', vec4(0, 0, 0, 1)), null, true) as unknown as Node<'vec4'>
    }

    const baseClip = evalClipSample(p0, false)
    if (!baseClip) return
    mat.vertexNode = baseClip

    if (normalMode === 'keep') return
    if (normalMode === 'flat') {
      mat.normalNode = normalFlat.normalize()
      return
    }

    const n0 = new VarNode(normalLocal.normalize(), null, true) as unknown as Node<'vec3'>
    const refUp = selectNode(abs(n0.y).lessThan(0.92), vec3(0, 1, 0), vec3(1, 0, 0)) as Node<'vec3'>
    const t0 = new VarNode(refUp.cross(n0).normalize(), null, true) as unknown as Node<'vec3'>
    const b0 = new VarNode(n0.cross(t0).normalize(), null, true) as unknown as Node<'vec3'>
    const eps = float(0.0015)

    const clipT = evalClipSample(p0.add(t0.mul(eps)), true)
    const clipB = evalClipSample(p0.add(b0.mul(eps)), true)
    if (!clipT || !clipB) return

    const v0 = new VarNode(unprojectClipToView(baseClip), null, true) as unknown as Node<'vec3'>
    const vT = unprojectClipToView(clipT)
    const vB = unprojectClipToView(clipB)
    const nCrossView = vT.sub(v0).cross(vB.sub(v0))
    const crossLen = length(nCrossView)
    const fallbackViewN = transformNormalToView(n0) as unknown as Node<'vec3'>
    const viewNrm = selectNode(
      crossLen.greaterThan(1e-7),
      nCrossView.div(max(crossLen, 1e-7)),
      fallbackViewN,
    ) as Node<'vec3'>
    mat.normalNode = varying(viewNrm, 'v_starryVertexNormal').normalize().mul(faceDirection)
    return
  }

  if (!fragTarget) return
  const n0 = new VarNode(normalLocal.normalize(), null, true) as unknown as Node<'vec3'>
  const evalDispSample = (posSample: Node<'vec3'>, isProbe: boolean): Node<'vec3'> => {
    const session = createTslSession(
      source,
      store,
      uv(),
      store.seconds,
      usedUniforms,
      'vertex',
      assets,
      envSampler,
      materialDefs,
      { positionLocal: posSample, isDerivativeProbe: isProbe },
    )
    const fVertInputs = session.createNodeInputs(fragTarget.id)
    if (!fVertInputs || !fVertInputs.connected('displacement')) return posSample
    const h = floatOf(fVertInputs.scalar('displacement'))
    const mid = floatOf(fVertInputs.scalar('displacementMidlevel'))
    const scale = floatOf(fVertInputs.scalar('displacementScale'))
    return new VarNode(posSample.add(n0.mul(h.sub(mid).mul(scale))), null, true) as unknown as Node<'vec3'>
  }

  const basePos = evalDispSample(p0, false)
  mat.positionNode = basePos

  if (normalMode === 'keep') return
  if (normalMode === 'flat') {
    mat.normalNode = normalFlat.normalize()
    return
  }

  const refUp = selectNode(abs(n0.y).lessThan(0.92), vec3(0, 1, 0), vec3(1, 0, 0)) as Node<'vec3'>
  const t0 = new VarNode(refUp.cross(n0).normalize(), null, true) as unknown as Node<'vec3'>
  const b0 = new VarNode(n0.cross(t0).normalize(), null, true) as unknown as Node<'vec3'>
  const eps = float(0.0015)

  const posT = evalDispSample(p0.add(t0.mul(eps)), true)
  const posB = evalDispSample(p0.add(b0.mul(eps)), true)
  const nCrossLocal = posT.sub(basePos).cross(posB.sub(basePos))
  const crossLen = length(nCrossLocal)
  const deformedLocalN = selectNode(
    crossLen.greaterThan(1e-7),
    nCrossLocal.div(max(crossLen, 1e-7)),
    n0,
  ) as Node<'vec3'>
  const viewNrm = transformNormalToView(deformedLocalN) as unknown as Node<'vec3'>
  mat.normalNode = varying(viewNrm, 'v_starryVertexNormal').normalize().mul(faceDirection)
}
/** 画布显示材质句柄。 */
export interface SurfaceMaterialHandle {
  material: NodeMaterial
  sphere: UniformNode<'float', number> | null
  /** 是否应放入带 IBL 的 3D 透视轨道场景中绘制。 */
  pbrScene: boolean
}

/** 构造 `mrtOutput` 多渲染目标材质（支持主颜色连接门控、Target 0..3 单目标检视与 2×2 四宫格同屏对比）。 */
function buildMrtSurfaceMaterial(
  source: Graph | GraphIndex,
  target: GNode,
  store: UniformStore,
  usedUniforms: Set<string>,
  channel: PreviewChannel,
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  materialDefs?: MaterialDefinitions,
): SurfaceMaterialHandle {
  const fragSession = createTslSession(
    source,
    store,
    uv(),
    store.seconds,
    usedUniforms,
    'fragment',
    assets,
    envSampler,
    materialDefs,
  )
  const inputs = fragSession.createNodeInputs(target.id)
  if (!inputs) {
    const fallback = new MeshBasicNodeMaterial()
    fallback.colorNode = vec3(0)
    fallback.toneMapped = false
    return { material: fallback, sphere: null, pbrScene: true }
  }

  const alphaMode = String(target.params.alphaMode ?? 'opaque')
  const side = resolveSide(target.params.side)
  const toneMapped = target.params.toneMapped !== false
  const wireframe = Boolean(target.params.wireframe)

  const mrt1Space: 'linear' | 'srgb' = target.params.mrt1Space === 'srgb' ? 'srgb' : 'linear'
  const mrt2Space: 'linear' | 'srgb' = target.params.mrt2Space === 'srgb' ? 'srgb' : 'linear'
  const mrt3Space: 'linear' | 'srgb' = target.params.mrt3Space === 'srgb' ? 'srgb' : 'linear'

  const mat = new MeshBasicNodeMaterial()
  mat.side = side
  mat.wireframe = wireframe
  applyVertexStageOutputs(source, target, mat, store, usedUniforms, assets, envSampler, materialDefs)

  const hasColor = inputs.connected('color')

  if (channel === 'target0') {
    if (!hasColor) {
      // 未将任何材质/颜色节点连入 `color` 端口时保持空黑，不输出默认占位材质
      mat.colorNode = vec3(0, 0, 0)
      mat.toneMapped = false
    } else if (toneMapped) {
      const raw0 = (inputs.color('color', vec3(0)) as Node<'vec3'>).max(0)
      mat.colorNode = raw0
      mat.toneMapped = true
    } else {
      const raw0 = (inputs.color('color', vec3(0)) as Node<'vec3'>).clamp(0, 1)
      mat.colorNode = sRGBTransferEOTF(raw0) as Node<'vec3'>
      mat.toneMapped = false
    }
    if (hasColor) {
      applyAlphaSettings(mat, alphaMode, inputs)
    }
    return { material: mat, sphere: null, pbrScene: true }
  }

  if (channel === 'mrt1' || channel === 'mrt2' || channel === 'mrt3') {
    mat.toneMapped = false
    const space = channel === 'mrt1' ? mrt1Space : channel === 'mrt2' ? mrt2Space : mrt3Space
    const raw = inputs.connected(channel) ? (inputs.color(channel, vec3(0)) as Node<'vec3'>) : vec3(0)
    mat.colorNode = encodeMrtForDisplay(raw, space)
    return { material: mat, sphere: null, pbrScene: true }
  }

  // `channel === 'quad'`：屏幕空间 2×2 四宫格实时同屏检视 Target 0 / MRT 1 / MRT 2 / MRT 3
  mat.toneMapped = false
  const raw0 = hasColor ? (inputs.color('color', vec3(0)) as Node<'vec3'>) : vec3(0)
  const disp0 = !hasColor
    ? vec3(0)
    : toneMapped
      ? encodeMrtForDisplay(raw0, 'srgb')
      : encodeMrtForDisplay(raw0, 'linear')
  const disp1 = inputs.connected('mrt1')
    ? encodeMrtForDisplay(inputs.color('mrt1', vec3(0)) as Node<'vec3'>, mrt1Space)
    : vec3(0.012, 0.015, 0.014)
  const disp2 = inputs.connected('mrt2')
    ? encodeMrtForDisplay(inputs.color('mrt2', vec3(0)) as Node<'vec3'>, mrt2Space)
    : vec3(0.012, 0.015, 0.014)
  const disp3 = inputs.connected('mrt3')
    ? encodeMrtForDisplay(inputs.color('mrt3', vec3(0)) as Node<'vec3'>, mrt3Space)
    : vec3(0.012, 0.015, 0.014)

  const isRight = screenUV.x.greaterThanEqual(0.5)
  const isBottom = screenUV.y.greaterThanEqual(0.5)
  const topRow = selectNode(isRight, disp1, disp0) as Node<'vec3'>
  const bottomRow = selectNode(isRight, disp3, disp2) as Node<'vec3'>
  const quadColor = selectNode(isBottom, bottomRow, topRow) as Node<'vec3'>

  const onCrosshair = abs(screenUV.x.sub(0.5))
    .lessThan(0.0022)
    .or(abs(screenUV.y.sub(0.5)).lessThan(0.0022))
  mat.colorNode = selectNode(onCrosshair, vec3(0.08, 0.12, 0.1), quadColor) as Node<'vec3'>

  return { material: mat, sphere: null, pbrScene: true }
}

/** 构造画布显示材质（自动分流平面/解析球面节点卡片缩略图、聚合节点运算预览与三维材质输出）。 */
export function makeSurfaceMaterial(
  source: Graph | GraphIndex,
  target: GNode | undefined,
  store: UniformStore,
  usedUniforms: Set<string>,
  options?: {
    sphere?: boolean | undefined
    thumbnail?: boolean | undefined
    thumbShape?: ThumbShape | undefined
    shadedThumb?: boolean | undefined
    channel?: PreviewChannel | undefined
    assets?: TextureAssetStore | undefined
    envSampler?: EnvPmremSampler | undefined
    materialDefs?: MaterialDefinitions | undefined
    activeAggregate?: AggregateNodeDef | null | undefined
    aggregateOutputPort?: string | undefined
  },
): SurfaceMaterialHandle {
  const isThumb = options?.thumbnail === true
  if (target && isMaterialOutputKind(target.kind) && !isThumb) {
    const effectiveChannel: PreviewChannel =
      target.kind === 'mrtOutput' ? (options?.channel ?? 'target0') : 'target0'
    return buildMrtSurfaceMaterial(
      source,
      target,
      store,
      usedUniforms,
      effectiveChannel,
      options?.assets,
      options?.envSampler,
      options?.materialDefs,
    )
  }

  const useSphereThumb = isThumb && options?.thumbShape === 'sphere'
  const stage: EvalStage = isThumb ? (useSphereThumb ? 'thumbnail-sphere' : 'thumbnail-plane') : 'fragment'
  const sphereFrame = useSphereThumb ? buildAnalyticThumbSphere(uv()) : undefined
  const isAggOutput = Boolean(target && target.kind === AGGREGATE_OUTPUT_KIND && !isThumb)
  const activeAgg = options?.activeAggregate ?? null
  const aggOutPort = isAggOutput
    ? (activeAgg?.outputs.find(p => p.key === options?.aggregateOutputPort) ?? activeAgg?.outputs[0])
    : undefined
  const value = target
    ? buildExpression(
        source,
        target.id,
        store,
        uv(),
        store.seconds,
        usedUniforms,
        aggOutPort?.key,
        stage,
        options?.assets,
        options?.envSampler,
        sphereFrame,
        options?.materialDefs,
        activeAgg,
      )
    : null
  const rgb = value ? valueToRGB(value, target, aggOutPort?.type) : vec3(0)
  const sphere = options?.sphere ? uniform(0) : null
  const shaded = sphereFrame
    ? compositeAnalyticSphereThumb(rgb, sphereFrame, options?.shadedThumb !== true)
    : sphere
      ? rgb.mul(mix(float(1), dotLight(), sphere))
      : rgb
  const material = new MeshBasicNodeMaterial()
  material.colorNode = sRGBTransferEOTF(shaded.clamp()) as Node<'vec3'>
  material.toneMapped = false
  if (!isThumb && !isAggOutput) {
    applyVertexStageOutputs(
      source,
      target,
      material,
      store,
      usedUniforms,
      options?.assets,
      options?.envSampler,
      options?.materialDefs,
    )
  }
  return { material, sphere, pbrScene: false }
}

/** 构造单张 PNG 离屏导出材质（兼容 `materialOutput`、`mrtOutput` 任意通道与 `aggregateOutput` 指定端口）。 */
export function makeExportMaterial(
  source: Graph | GraphIndex,
  target: GNode | undefined,
  store: UniformStore,
  usedUniforms: Set<string>,
  coordOverride?: { x: Node<'float'>; y: Node<'float'> },
  options?: {
    channel?: BakeChannel | undefined
    resolution?: number | undefined
    assets?: TextureAssetStore | undefined
    envSampler?: EnvPmremSampler | undefined
    materialDefs?: MaterialDefinitions | undefined
    activeAggregate?: AggregateNodeDef | null | undefined
    aggregateOutputPort?: string | undefined
  },
): MeshBasicNodeMaterial {
  const coord = coordOverride ? vec2(coordOverride.x, coordOverride.y) : uv()
  const material = new MeshBasicNodeMaterial()
  material.toneMapped = false

  if (!target) {
    material.colorNode = vec3(0)
    return material
  }

  const channel = options?.channel ?? (isMaterialOutputKind(target.kind) ? 'target0' : 'aggregate')
  if (!isMaterialOutputKind(target.kind) || channel === 'aggregate') {
    const activeAgg = options?.activeAggregate ?? null
    const aggOutPort =
      target.kind === AGGREGATE_OUTPUT_KIND
        ? (activeAgg?.outputs.find(p => p.key === options?.aggregateOutputPort) ?? activeAgg?.outputs[0])
        : undefined
    const value = buildExpression(
      source,
      target.id,
      store,
      coord,
      store.seconds,
      usedUniforms,
      aggOutPort?.key,
      'fragment',
      options?.assets,
      options?.envSampler,
      undefined,
      options?.materialDefs,
      activeAgg,
    )
    const rgb = valueToRGB(value, target, aggOutPort?.type)
    material.colorNode = rgb.clamp() as Node<'vec3'>
    return material
  }

  const session = createTslSession(
    source,
    store,
    coord,
    store.seconds,
    usedUniforms,
    'fragment',
    options?.assets,
    options?.envSampler,
    options?.materialDefs,
  )
  const inputs = session.createNodeInputs(target.id)
  if (!inputs) {
    material.colorNode = vec3(0)
    return material
  }

  if (channel === 'target0') {
    if (!inputs.connected('color')) {
      material.colorNode = vec3(0)
    } else {
      const toneMapped = target.params.toneMapped !== false
      const raw0 = inputs.color('color', vec3(0)) as Node<'vec3'>
      material.colorNode = encodeMrtForBake(raw0, toneMapped ? 'srgb' : 'linear')
    }
    const alphaMode = String(target.params.alphaMode ?? 'opaque')
    if (alphaMode !== 'opaque' || inputs.connected('opacity')) {
      material.transparent = true
      material.opacityNode = floatOf(inputs.scalar('opacity')).clamp()
    }
    return material
  }

  const spaceKey = `${channel}Space` as const
  const space: 'linear' | 'srgb' = target.params[spaceKey] === 'srgb' ? 'srgb' : 'linear'
  const raw = inputs.connected(channel) ? (inputs.color(channel, vec3(0)) as Node<'vec3'>) : vec3(0)
  material.colorNode = encodeMrtForBake(raw, space)
  return material
}

/**
 * 构造原生 WebGPU 多渲染目标（`MRTNode`）硬件单遍烘焙材质：
 * 共享同一 `CompileSession` 记忆化表，在单次 Fragment Pass 内同时向多附件 `RenderTarget` 写出所有活跃 MRT 目标。
 */
export function makeHardwareMrtBakeMaterial(
  source: Graph | GraphIndex,
  target: GNode,
  targets: readonly MrtBakeTargetSpec[],
  store: UniformStore,
  usedUniforms: Set<string>,
  options?: {
    assets?: TextureAssetStore | undefined
    envSampler?: EnvPmremSampler | undefined
    materialDefs?: MaterialDefinitions | undefined
  },
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.toneMapped = false

  const session = createTslSession(
    source,
    store,
    uv(),
    store.seconds,
    usedUniforms,
    'fragment',
    options?.assets,
    options?.envSampler,
    options?.materialDefs,
  )
  const inputs = session.createNodeInputs(target.id)
  if (!inputs) {
    material.colorNode = vec3(0)
    return material
  }

  const alphaMode = String(target.params.alphaMode ?? 'opaque')
  const alphaNode =
    alphaMode !== 'opaque' || inputs.connected('opacity')
      ? floatOf(inputs.scalar('opacity')).clamp(0, 1)
      : float(1)

  const mrtOutputs: Record<string, Node> = {}
  for (const spec of targets) {
    const connected = inputs.connected(spec.portKey)
    const raw = connected ? (inputs.color(spec.portKey, vec3(0)) as Node<'vec3'>) : vec3(0)
    const encoded = connected ? encodeMrtForBake(raw, spec.space) : vec3(0)
    const alpha = spec.portKey === 'color' ? alphaNode : float(1)
    mrtOutputs[spec.mrtName] = vec4(encoded, alpha)
  }

  material.mrtNode = mrt(mrtOutputs)
  return material
}
