/**
 * 节点卡片 2D 缩略图画布上的零几何切换解析球面映射（Analytic Sphere Mapping）。
 * 在单遍正交平面 Pass 内解析合成单位球体的正交切线帧（N / T / B）、前半球球面 UV、微透视观察向量与 fwidth 抗锯齿轮廓。
 */

import {
  asin,
  atan,
  clamp,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  select,
  smoothstep,
  sqrt,
  vec2,
  vec3,
} from 'three/tsl'
import { VarNode, type Node } from 'three/webgpu'

const selectVec3 = select as unknown as (cond: Node, ifTrue: Node, ifFalse: Node) => Node<'vec3'>

/** 缩略图单像素上的解析虚拟球体几何上下文。 */
export interface AnalyticThumbSphere {
  /** 前半球无接缝球面 UV `[0, 1]^2`。 */
  readonly uv: Node<'vec2'>
  /** 单位球面三维坐标 `[-1, 1]^3`（同时作为局部、世界与观察空间位置）。 */
  readonly position: Node<'vec3'>
  /** 单位球面外法线。 */
  readonly normal: Node<'vec3'>
  /** 沿纬线方向正交单位切线。 */
  readonly tangent: Node<'vec3'>
  /** 沿经线方向正交单位副切线（构成右手正交基 `[T, B, N]`）。 */
  readonly bitangent: Node<'vec3'>
  /** 微透视视线方向（指向虚拟相机）。 */
  readonly viewDir: Node<'vec3'>
  /** 归一化半径平方（`<= 1.0` 位于球面内，`> 1.0` 位于球外背景）。 */
  readonly r2: Node<'float'>
}

const SPHERE_RADIUS = 0.84
const INV_PI = 1 / Math.PI

/** 由 `[0, 1]^2` 缩略图平面 UV 构造解析球面上下文（关键中间量写入 `VarNode` 避免重复求值）。 */
export function buildAnalyticThumbSphere(rawUv: Node<'vec2'>): AnalyticThumbSphere {
  const p = rawUv.mul(2.0).sub(1.0)
  const q = new VarNode(p.div(SPHERE_RADIUS), null, true) as unknown as Node<'vec2'>
  const r2 = new VarNode(q.dot(q), null, true) as unknown as Node<'float'>

  const clampedR2 = min(r2, float(1.0))
  const z = sqrt(max(float(1.0).sub(clampedR2), float(0.0)))
  const normal = new VarNode(vec3(q.x, q.y, z).normalize(), null, true) as unknown as Node<'vec3'>

  const tRaw = vec3(normal.z, float(0.0), normal.x.negate())
  const tLen = length(tRaw)
  const tangent = new VarNode(
    selectVec3(tLen.greaterThan(1e-4), tRaw.div(max(tLen, 1e-4)), vec3(1.0, 0.0, 0.0)),
    null,
    true,
  ) as unknown as Node<'vec3'>
  const bitangent = new VarNode(normal.cross(tangent).normalize(), null, true) as unknown as Node<'vec3'>

  const u = atan(normal.x, max(normal.z, float(1e-4))).mul(INV_PI).add(0.5)
  const v = asin(clamp(normal.y, -1.0, 1.0)).mul(INV_PI).add(0.5)
  const sphereUv = new VarNode(vec2(u, v), null, true) as unknown as Node<'vec2'>

  const viewDir = new VarNode(
    vec3(q.x.mul(-0.26), q.y.mul(-0.26), float(1.0)).normalize(),
    null,
    true,
  ) as unknown as Node<'vec3'>

  return {
    uv: sphereUv,
    position: normal,
    normal,
    tangent,
    bitangent,
    viewDir,
    r2,
  }
}

/**
 * 将 sRGB 颜色合成至缩略图解析球体轮廓内：
 * - 非受光常规节点（如噪声/色阶手动切至球面）自动叠加柔和三点球面明暗；
 * - 球外绘制暗调影棚径向衬底与 1px 抗锯齿轮廓微边缘，确保深色黑曜材质同样层次分明。
 */
export function compositeAnalyticSphereThumb(
  srgbColor: Node<'vec3'>,
  frame: AnalyticThumbSphere,
  applyFakeLight: boolean,
): Node<'vec3'> {
  let surface = srgbColor.clamp(0.0, 1.0)
  if (applyFakeLight) {
    const key = frame.normal.dot(vec3(-0.43, 0.56, 0.71)).max(0.0).mul(0.76).add(0.32)
    surface = surface.mul(key).clamp(0.0, 1.0)
  }

  // 掠射角极轻微轮廓勾边，防止纯黑材质与卡片底色融为一体
  const grazing = smoothstep(float(0.74), float(1.0), min(frame.r2, float(1.0)))
  surface = surface.add(vec3(0.045, 0.058, 0.054).mul(grazing)).clamp(0.0, 1.0)

  const aa = max(fwidth(frame.r2), float(0.014))
  const mask = smoothstep(float(1.0).add(aa.mul(0.5)), float(1.0).sub(aa.mul(0.5)), frame.r2)
  const backdrop = mix(
    vec3(0.125, 0.148, 0.144),
    vec3(0.074, 0.088, 0.086),
    clamp(frame.r2.mul(0.46), 0.0, 1.0),
  )

  return mix(backdrop, surface, mask)
}
