/**
 * 着色器预览材质、多渲染目标（MRT）视窗材质、聚合节点运算预览材质与硬件单遍多附件离屏烘焙材质工厂。
 */

import {
  abs,
  element,
  float,
  mix,
  mrt,
  normalView,
  screenUV,
  select,
  split,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  uint,
  uniform,
  uv,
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
  isOutputKind,
  isTexturePortType,
  nodeSignature,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type GraphIndex,
  type MaterialDefinitions,
  type NodeInputs,
  type PortType,
  type ThumbShape,
} from '../../graph'
import { laneCount, laneType, matrixSize } from '../../math'
import type { TextureAssetStore } from '../assets/TextureAssetStore'
import { applyToneMappingTsl } from '../core/ToneMapping'
import type { UniformStore } from '../core/UniformStore'
import {
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  type BakeChannel,
  type EvalStage,
  type PreviewChannel,
  type ToneMappingMode,
} from '../types'
import { buildAnalyticThumbSphere, compositeAnalyticSphereThumb } from './AnalyticThumbSphere'
import { buildExpression, createTslSession } from './ExpressionBuilder'
import type { EnvPmremSampler } from './MaterialLighting'
import { applyVertexStageOutputs } from './VertexStageBuilder'

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const selectNode = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const floatOf = float as unknown as (value: Node) => Node<'float'>
const vec2Of = vec2 as unknown as (...args: Node[]) => Node<'vec2'>
const vec3Of = vec3 as unknown as (...args: Node[]) => Node<'vec3'>

/** 硬件单遍 MRT 烘焙的单个渲染目标附件描述。 */
export interface MrtBakeTargetSpec {
  readonly portKey: 'color' | 'mrt1' | 'mrt2' | 'mrt3'
  readonly mrtName: 'output' | 'mrt1' | 'mrt2' | 'mrt3'
  readonly suffix: string
  readonly space: 'linear' | 'srgb'
}

/** 画布显示材质句柄。 */
export interface SurfaceMaterialHandle {
  material: NodeMaterial
  sphere: UniformNode<'float', number> | null
  /** 是否应放入带 HDR 背景的 3D 透视轨道场景中绘制。 */
  pbrScene: boolean
}

/** 按统一可视化规则将任意原生节点值转为 RGB：标量灰度显示，二维补零，四维取前三，方阵取前三元素。 */
export function valueToRGB(
  value: Node,
  node: { kind: string; signature?: string | undefined } | undefined,
  explicitType?: PortType | undefined,
): Node<'vec3'> {
  const sig = node ? nodeSignature(node) : undefined
  const def = node ? definitionOf(node.kind) : undefined
  const previewType: PortType = explicitType ?? sig?.previewType ?? def?.previewType ?? sig?.output ?? 'color'
  if (isTexturePortType(previewType)) {
    return split(value, 'xyz') as Node<'vec3'>
  }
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

function dotLight(): Node<'float'> {
  return normalView.dot(vec3(-0.43, 0.56, 0.71)).max(0).mul(0.72).add(0.36)
}

function resolveSide(raw: unknown): Side {
  if (raw === 'double') return DoubleSide
  if (raw === 'back') return BackSide
  return FrontSide
}

/** 将节点图的透明混合模式（不透明 / Alpha 裁剪 / 透明混合）写入 Three.js `NodeMaterial` 状态。 */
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

/** 按 MRT 通道色彩空间配置执行预览展示编码（线性空间直出，sRGB 空间施加所选色调映射；未传曝光时自动绑定渲染器动态曝光）。 */
function encodeMrtForDisplay(
  raw: Node<'vec3'>,
  space: 'linear' | 'srgb',
  toneMappingMode: ToneMappingMode = DEFAULT_TONE_MAPPING,
  exposure?: number,
): Node<'vec3'> {
  if (space === 'srgb') {
    return applyToneMappingTsl(raw, toneMappingMode, exposure)
  }
  return sRGBTransferEOTF(raw.clamp(0, 1)) as Node<'vec3'>
}

/** 按 MRT 通道色彩空间配置执行离屏 PNG 烘焙编码（与预览色调映射规则统一，Reinhard 与旧版逐像素一致）。 */
function encodeMrtForBake(
  raw: Node<'vec3'>,
  space: 'linear' | 'srgb',
  toneMappingMode: ToneMappingMode = DEFAULT_TONE_MAPPING,
  exposure = DEFAULT_EXPOSURE,
): Node<'vec3'> {
  if (space === 'srgb') {
    const mapped = applyToneMappingTsl(raw, toneMappingMode, exposure)
    return (sRGBTransferOETF(mapped.max(0)) as Node<'vec3'>).clamp(0, 1)
  }
  return raw.clamp(0, 1)
}

/** 为 `mrtOutput` 节点构建单通道或 2×2 四宫格同屏诊断预览的 WebGPU 材质（复用唯一片元表达式）。 */
function buildMrtSurfaceMaterial(
  source: Graph | GraphIndex,
  target: GNode,
  store: UniformStore,
  usedUniforms: Set<string>,
  channel: PreviewChannel,
  assets?: TextureAssetStore,
  envSampler?: EnvPmremSampler,
  materialDefs?: MaterialDefinitions,
  toneMappingMode: ToneMappingMode = DEFAULT_TONE_MAPPING,
  exposure?: number,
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
      mat.colorNode = vec3(0, 0, 0)
      mat.toneMapped = false
    } else if (toneMapped) {
      mat.colorNode = (inputs.color('color', vec3(0)) as Node<'vec3'>).max(0)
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
    mat.colorNode = encodeMrtForDisplay(raw, space, toneMappingMode, exposure)
    return { material: mat, sphere: null, pbrScene: true }
  }

  mat.toneMapped = false
  const raw0 = hasColor ? (inputs.color('color', vec3(0)) as Node<'vec3'>) : vec3(0)
  const disp0 = !hasColor
    ? vec3(0)
    : toneMapped
      ? encodeMrtForDisplay(raw0, 'srgb', toneMappingMode, exposure)
      : encodeMrtForDisplay(raw0, 'linear', toneMappingMode, exposure)
  const disp1 = inputs.connected('mrt1')
    ? encodeMrtForDisplay(inputs.color('mrt1', vec3(0)) as Node<'vec3'>, mrt1Space, toneMappingMode, exposure)
    : vec3(0.012, 0.015, 0.014)
  const disp2 = inputs.connected('mrt2')
    ? encodeMrtForDisplay(inputs.color('mrt2', vec3(0)) as Node<'vec3'>, mrt2Space, toneMappingMode, exposure)
    : vec3(0.012, 0.015, 0.014)
  const disp3 = inputs.connected('mrt3')
    ? encodeMrtForDisplay(inputs.color('mrt3', vec3(0)) as Node<'vec3'>, mrt3Space, toneMappingMode, exposure)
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
    toneMapping?: ToneMappingMode | undefined
    exposure?: number | undefined
  },
): SurfaceMaterialHandle {
  const isThumb = options?.thumbnail === true
  if (target && isOutputKind(target.kind) && !isThumb) {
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
      options?.toneMapping,
      options?.exposure,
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
    assets?: TextureAssetStore | undefined
    envSampler?: EnvPmremSampler | undefined
    materialDefs?: MaterialDefinitions | undefined
    activeAggregate?: AggregateNodeDef | null | undefined
    aggregateOutputPort?: string | undefined
    toneMapping?: ToneMappingMode | undefined
    exposure?: number | undefined
  },
): MeshBasicNodeMaterial {
  const coord = coordOverride ? vec2(coordOverride.x, coordOverride.y) : uv()
  const material = new MeshBasicNodeMaterial()
  material.toneMapped = false

  if (!target) {
    material.colorNode = vec3(0)
    return material
  }

  const channel = options?.channel ?? (isOutputKind(target.kind) ? 'target0' : 'aggregate')
  if (!isOutputKind(target.kind) || channel === 'aggregate') {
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
      material.colorNode = encodeMrtForBake(
        raw0,
        toneMapped ? 'srgb' : 'linear',
        options?.toneMapping,
        options?.exposure,
      )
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
  material.colorNode = encodeMrtForBake(raw, space, options?.toneMapping, options?.exposure)
  return material
}

/** 构造原生 WebGPU 多渲染目标（`MRTNode`）硬件单遍烘焙材质。 */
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
    toneMapping?: ToneMappingMode | undefined
    exposure?: number | undefined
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
    const encoded = connected ? encodeMrtForBake(raw, spec.space, options?.toneMapping, options?.exposure) : vec3(0)
    const alpha = spec.portKey === 'color' ? alphaNode : float(1)
    mrtOutputs[spec.mrtName] = vec4(encoded, alpha)
  }

  material.mrtNode = mrt(mrtOutputs)
  return material
}
