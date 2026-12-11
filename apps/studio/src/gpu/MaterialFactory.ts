/**
 * 着色器预览材质与导出材质工厂。
 * 负责将任意原生类型（标量、向量、方阵、布尔）映射为统一 RGB 可视化颜色，
 * 并分别构造带 sRGB 校正与可选球体光照的画布显示材质，以及原始像素导出材质。
 */

import { element, float, mix, normalView, select, split, sRGBTransferEOTF, uint, uniform, uv, vec2, vec3 } from 'three/tsl'
import { MeshBasicNodeMaterial, VarNode, type Node, type UniformNode } from 'three/webgpu'
import { definitionOf, nodeSignature, type GNode, type Graph, type GraphIndex } from '../graph'
import { laneCount, laneType, matrixSize, type MathType } from '../math'
import { buildExpression } from './ExpressionBuilder'
import type { UniformStore } from './UniformStore'

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const selectNode = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node
const floatOf = float as unknown as (value: Node) => Node<'float'>
const vec2Of = vec2 as unknown as (...args: Node[]) => Node<'vec2'>
const vec3Of = vec3 as unknown as (...args: Node[]) => Node<'vec3'>

/** 按统一可视化规则将任意原生节点值转为 RGB：标量灰度显示，二维补零，四维取前三，方阵取前三元素。 */
export function valueToRGB(
  value: Node,
  node: { kind: string; signature?: string | undefined } | undefined,
): Node<'vec3'> {
  const sig = node ? nodeSignature(node) : undefined
  const def = node ? definitionOf(node.kind) : undefined
  const previewType: MathType = sig?.previewType ?? def?.previewType ?? sig?.output ?? 'color'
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

/** 球体预览专用的柔和定向光因子（平面预览、缩略图与导出 PNG 保持原始无光照颜色）。 */
function dotLight(): Node<'float'> {
  return normalView.dot(vec3(-0.43, 0.56, 0.71)).max(0).mul(0.72).add(0.36)
}

/** 画布显示材质句柄（可选携带球体光照混合开关 uniform）。 */
export interface SurfaceMaterialHandle {
  material: MeshBasicNodeMaterial
  sphere: UniformNode<'float', number> | null
}

/** 构造画布显示材质（输出经 `sRGBTransferEOTF` 抵消画布默认线性→sRGB 转换）。 */
export function makeSurfaceMaterial(
  source: Graph | GraphIndex,
  target: GNode | undefined,
  store: UniformStore,
  usedUniforms: Set<string>,
  options?: { sphere?: boolean },
): SurfaceMaterialHandle {
  const value = target ? buildExpression(source, target.id, store, uv(), store.seconds, usedUniforms) : null
  const rgb = value ? valueToRGB(value, target) : vec3(0)
  const sphere = options?.sphere ? uniform(0) : null
  const shaded = sphere ? rgb.mul(mix(float(1), dotLight(), sphere)) : rgb
  const material = new MeshBasicNodeMaterial()
  material.colorNode = sRGBTransferEOTF(shaded.clamp()) as Node<'vec3'>
  material.toneMapped = false
  return { material, sphere }
}

/** 构造离屏导出材质（渲染到 `RenderTarget` 时不做色彩空间变换，直接输出 `[0, 1]` 钳制 RGB）。 */
export function makeExportMaterial(
  source: Graph | GraphIndex,
  target: GNode | undefined,
  store: UniformStore,
  usedUniforms: Set<string>,
  coordOverride?: { x: Node<'float'>; y: Node<'float'> },
): MeshBasicNodeMaterial {
  const coord = coordOverride ? vec2(coordOverride.x, coordOverride.y) : uv()
  const value = target ? buildExpression(source, target.id, store, coord, store.seconds, usedUniforms) : null
  const rgb = value ? valueToRGB(value, target) : vec3(0)
  const material = new MeshBasicNodeMaterial()
  material.colorNode = rgb.clamp() as Node<'vec3'>
  material.toneMapped = false
  return material
}
