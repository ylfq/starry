/**
 * 顶点着色器阶段编译与变形法线同步器。
 * 将独立 `vertexOutput`（裁剪空间 `clipPosition`）以及片元终点 `displacement` 端口联合编译至材质的 Vertex 阶段，
 * 并在裁剪空间变形或法线置换后自动通过切平面雅可比微差分同步重算变形法线。
 */

import {
  abs,
  cameraProjectionMatrixInverse,
  faceDirection,
  float,
  length,
  max,
  normalFlat,
  normalLocal,
  positionGeometry,
  select,
  split,
  transformNormalToView,
  uv,
  varying,
  vec3,
  vec4,
} from 'three/tsl'
import { VarNode, type Node, type NodeMaterial } from 'three/webgpu'
import {
  isOutputKind,
  type GNode,
  type Graph,
  type GraphIndex,
  type MaterialDefinitions,
} from '../../graph'
import type { TextureAssetStore } from '../assets/TextureAssetStore'
import type { UniformStore } from '../core/UniformStore'
import { createTslSession } from './ExpressionBuilder'
import type { EnvPmremSampler } from './MaterialLighting'

const selectNode = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const floatOf = float as unknown as (value: Node) => Node<'float'>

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

/** 由局部法线 `n0` 构造正交切平面微差分基底 `(t0, b0)`，供裁剪变形与顶点置换共用。 */
function buildLocalTangentBasis(n0: Node<'vec3'>): { readonly t0: Node<'vec3'>; readonly b0: Node<'vec3'> } {
  const refUp = selectNode(abs(n0.y).lessThan(0.92), vec3(0, 1, 0), vec3(1, 0, 0)) as Node<'vec3'>
  const t0 = new VarNode(refUp.cross(n0).normalize(), null, true) as unknown as Node<'vec3'>
  const b0 = new VarNode(n0.cross(t0).normalize(), null, true) as unknown as Node<'vec3'>
  return { t0, b0 }
}

/** 由切平面两条微差分切向量计算安全归一化法线，过小时退化为 `fallback`。 */
function safeCrossNormal(dT: Node<'vec3'>, dB: Node<'vec3'>, fallback: Node<'vec3'>): Node<'vec3'> {
  const nCross = dT.cross(dB)
  const crossLen = length(nCross)
  return selectNode(crossLen.greaterThan(1e-7), nCross.div(max(crossLen, 1e-7)), fallback) as Node<'vec3'>
}

const DIFF_EPS = float(0.0015)

/**
 * 将独立 `vertexOutput`（`clipPosition`）以及片元终点 `displacement` 端口联合编译至材质的 Vertex 阶段，
 * 并按 `normalMode` 自动同步更新片元光照法线。
 */
export function applyVertexStageOutputs(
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
      isOutputKind(fragTarget.kind) &&
      hasIncomingPort(source, fragTarget.id, 'displacement'),
  )
  if (!hasClipPort && !hasFragDisp) return

  const normalMode = String(vertexTarget?.params.normalMode ?? 'smooth')
  const p0 = new VarNode(positionGeometry, null, true) as unknown as Node<'vec3'>
  const n0 = new VarNode(normalLocal.normalize(), null, true) as unknown as Node<'vec3'>

  const makeVertexSession = (posSample: Node<'vec3'>, isProbe: boolean) =>
    createTslSession(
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

  if (hasClipPort && vertexTarget) {
    const evalClipSample = (posSample: Node<'vec3'>, isProbe: boolean): Node<'vec4'> | null => {
      const vInputs = makeVertexSession(posSample, isProbe).createNodeInputs(vertexTarget.id)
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

    const { t0, b0 } = buildLocalTangentBasis(n0)
    const clipT = evalClipSample(p0.add(t0.mul(DIFF_EPS)), true)
    const clipB = evalClipSample(p0.add(b0.mul(DIFF_EPS)), true)
    if (!clipT || !clipB) return

    const v0 = new VarNode(unprojectClipToView(baseClip), null, true) as unknown as Node<'vec3'>
    const viewNrm = safeCrossNormal(
      unprojectClipToView(clipT).sub(v0),
      unprojectClipToView(clipB).sub(v0),
      transformNormalToView(n0) as unknown as Node<'vec3'>,
    )
    mat.normalNode = varying(viewNrm, 'v_starryVertexNormal').normalize().mul(faceDirection)
    return
  }

  if (!fragTarget) return
  const evalDispSample = (posSample: Node<'vec3'>, isProbe: boolean): Node<'vec3'> => {
    const fVertInputs = makeVertexSession(posSample, isProbe).createNodeInputs(fragTarget.id)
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

  const { t0, b0 } = buildLocalTangentBasis(n0)
  const posT = evalDispSample(p0.add(t0.mul(DIFF_EPS)), true)
  const posB = evalDispSample(p0.add(b0.mul(DIFF_EPS)), true)
  const deformedLocalN = safeCrossNormal(posT.sub(basePos), posB.sub(basePos), n0)
  const viewNrm = transformNormalToView(deformedLocalN) as unknown as Node<'vec3'>
  mat.normalNode = varying(viewNrm, 'v_starryVertexNormal').normalize().mul(faceDirection)
}
