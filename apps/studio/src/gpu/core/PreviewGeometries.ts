/**
 * 材质预览共享三维几何体库（平面、球体、硬边双尖水晶多面体、倒角方块、环结、高密布面）。
 * 所有几何体启动时一次性预计算 MikkTSpace 切线与 `uv1`~`uv3` 别名属性，保证法线贴图、各向异性与视差节点准确一致。
 */

import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  PlaneGeometry,
  SphereGeometry,
  TorusKnotGeometry,
  Uint16BufferAttribute,
  Vector3,
} from 'three/webgpu'
import type { PreviewMode } from '../types'

/** 构造带平滑圆角法线与保留索引 UV 拓扑的倒角立方体几何体，保证 `computeTangents()` 成功执行。 */
function createIndexedRoundedBox(size: number, radius: number, segments: number): BufferGeometry {
  const geo = new BoxGeometry(size, size, size, segments, segments, segments)
  const pos = geo.getAttribute('position')
  const nrm = geo.getAttribute('normal')
  const half = size * 0.5
  const inner = Math.max(0.001, half - radius)
  const p = new Vector3()
  const clamped = new Vector3()
  const dir = new Vector3()

  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i)
    clamped.set(
      Math.max(-inner, Math.min(inner, p.x)),
      Math.max(-inner, Math.min(inner, p.y)),
      Math.max(-inner, Math.min(inner, p.z)),
    )
    dir.subVectors(p, clamped)
    if (dir.lengthSq() > 1e-8) {
      dir.normalize()
    } else {
      dir.fromBufferAttribute(nrm, i).normalize()
    }
    nrm.setXYZ(i, dir.x, dir.y, dir.z)
    pos.setXYZ(i, clamped.x + dir.x * radius, clamped.y + dir.y * radius, clamped.z + dir.z * radius)
  }
  pos.needsUpdate = true
  nrm.needsUpdate = true
  return geo
}

/**
 * 构造硬边双尖六方多切面水晶多面体（42 个严格共面独立硬边晶面）：
 * 按切面拆分顶点并写入解析平面法线与等距切平面 UV，同时保留索引以生成精确切线帧。
 */
function createHardEdgedCrystalGeometry(): BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const worldUp = new Vector3(0, 1, 0)
  const edgeA = new Vector3()
  const edgeB = new Vector3()
  const faceNormal = new Vector3()
  const centroid = new Vector3()
  const uAxis = new Vector3()
  const vAxis = new Vector3()

  const emitFlatFacet = (verts: readonly Vector3[]): void => {
    centroid.set(0, 0, 0)
    for (const v of verts) centroid.add(v)
    centroid.multiplyScalar(1 / verts.length)

    edgeA.subVectors(verts[1]!, verts[0]!)
    edgeB.subVectors(verts[2]!, verts[0]!)
    faceNormal.crossVectors(edgeA, edgeB).normalize()

    const ordered = faceNormal.dot(centroid) < 0 ? [...verts].reverse() : verts
    if (ordered !== verts) {
      faceNormal.negate()
    }

    if (Math.abs(faceNormal.y) > 0.999) {
      uAxis.set(1, 0, 0)
    } else {
      uAxis.crossVectors(worldUp, faceNormal).normalize()
    }
    vAxis.crossVectors(faceNormal, uAxis).normalize()

    const baseIdx = positions.length / 3
    for (const p of ordered) {
      positions.push(p.x, p.y, p.z)
      normals.push(faceNormal.x, faceNormal.y, faceNormal.z)
      uvs.push(p.dot(uAxis) * 0.46 + 0.5, p.dot(vAxis) * 0.46 + 0.5)
    }

    for (let i = 1; i < ordered.length - 1; i++) {
      indices.push(baseIdx, baseIdx + i, baseIdx + i + 1)
    }
  }

  const sides = 6
  const step = (Math.PI * 2) / sides
  const halfStep = step * 0.5
  const radialHabit = [1.04, 0.95, 1.04, 0.95, 1.04, 0.95] as const

  const ringPoint = (y: number, radius: number, angle: number): Vector3 =>
    new Vector3(radius * Math.sin(angle), y, radius * Math.cos(angle))

  const topApex = new Vector3(0, 1.08, 0)
  const botApex = new Vector3(0, -1.06, 0)

  const crownRing: Vector3[] = []
  const upperGirdle: Vector3[] = []
  const lowerGirdle: Vector3[] = []
  const pavilionRing: Vector3[] = []

  for (let i = 0; i < sides; i++) {
    const h = radialHabit[i]!
    const crownAngle = i * step + halfStep
    const girdleAngle = i * step
    crownRing.push(ringPoint(0.7, 0.41, crownAngle))
    upperGirdle.push(ringPoint(0.41, 0.66 * h, girdleAngle))
    lowerGirdle.push(ringPoint(-0.39, 0.62 * h, girdleAngle))
    pavilionRing.push(ringPoint(-0.69, 0.39, crownAngle))
  }

  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides
    const prev = (i + sides - 1) % sides
    emitFlatFacet([topApex, crownRing[i]!, crownRing[next]!])
    emitFlatFacet([crownRing[i]!, upperGirdle[i]!, upperGirdle[next]!])
    emitFlatFacet([crownRing[prev]!, upperGirdle[i]!, crownRing[i]!])
    emitFlatFacet([upperGirdle[i]!, lowerGirdle[i]!, lowerGirdle[next]!, upperGirdle[next]!])
    emitFlatFacet([lowerGirdle[i]!, pavilionRing[i]!, lowerGirdle[next]!])
    emitFlatFacet([lowerGirdle[i]!, pavilionRing[prev]!, pavilionRing[i]!])
    emitFlatFacet([pavilionRing[next]!, pavilionRing[i]!, botApex])
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geo.setIndex(new Uint16BufferAttribute(indices, 1))
  return geo
}

/** 预览视窗共享几何体集合，负责按模式查询与统一释放。 */
export class PreviewGeometrySet {
  readonly plane = new PlaneGeometry(2, 2)
  readonly sphere = new SphereGeometry(1, 64, 48)
  readonly crystal = createHardEdgedCrystalGeometry()
  readonly box = createIndexedRoundedBox(1.32, 0.14, 14)
  readonly torus = new TorusKnotGeometry(0.62, 0.21, 128, 28)
  readonly cloth = new PlaneGeometry(1.78, 1.78, 72, 72)

  constructor() {
    for (const geo of this.all()) {
      geo.computeTangents()
      const count = geo.getAttribute('position').count
      const uv0 = geo.getAttribute('uv')
      if (uv0) {
        for (const alias of ['uv1', 'uv2', 'uv3'] as const) {
          if (!geo.getAttribute(alias)) geo.setAttribute(alias, uv0)
        }
      }
      if (!geo.getAttribute('color')) {
        geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3))
      }
      if (!geo.getAttribute('skinIndex')) {
        geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4))
      }
      if (!geo.getAttribute('skinWeight')) {
        const weights = new Float32Array(count * 4)
        for (let i = 0; i < count; i++) weights[i * 4] = 1
        geo.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
      }
    }
  }

  forMode(mode: PreviewMode): BufferGeometry {
    switch (mode) {
      case 'crystal':
        return this.crystal
      case 'box':
        return this.box
      case 'torus':
        return this.torus
      case 'cloth':
        return this.cloth
      case 'sphere':
        return this.sphere
      default:
        return this.plane
    }
  }

  private all(): readonly BufferGeometry[] {
    return [this.plane, this.sphere, this.crystal, this.box, this.torus, this.cloth]
  }

  dispose(): void {
    for (const geo of this.all()) geo.dispose()
  }
}
