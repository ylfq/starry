/**
 * 基础聚合节点着色器案例集合（琥珀单纯形、冰川晶胞、靛蓝晶脉、流光柏林）。
 * 演示以纯运算自定义聚合节点替代程序化纹理，并可同时输出颜色与高度供 3D 着色器复用。
 */

import { buildAggregateShaderPayload, GraphBuilder, type ShowcasePayload } from './GraphBuilder'

/** AGG—001 琥珀单纯形：基于三维局部几何坐标的 3D 单纯形色带聚合节点，无缝驱动 3D Standard PBR 材质。 */
export function amberCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'color', 0, 0.1)
  const scaled = g.node('product', 1, 0.1, { signature: 'color', params: { b: [2.6, 2.6, 2.6] } })
  const simplex = g.node('simplexNoise', 2, 0.1, { signature: 'color' })
  const ramp = g.node('ramp', 3, 0.0, { params: { contrast: 1.25 } })
  const output = g.aggOutput(4, 0.1)

  g.link(coordIn, scaled, 'a')
  g.link(scaled, simplex, 'coord')
  g.link(simplex, ramp, 'factor')
  g.link(ramp, output, 'color')
  g.link(simplex, output, 'height')

  return buildAggregateShaderPayload({
    id: 'amber-simplex',
    name: '琥珀单纯形',
    en: 'Amber Simplex',
    color: '#d5a76b',
    description: '接收三维几何坐标执行 3D 单纯形噪声采样，无缝输出琥珀色带颜色与标量高度场。',
    innerGraph: g.build(),
    coordKind: 'position',
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: { scale: -0.34, offset: 0.56, metallic: 0.06, normalStrength: 0.85 },
  })
}

/** AGG—002 冰川晶胞：以三维几何坐标驱动 3D Voronoi F1 最近距离构建无缝冰晶聚合节点与 3D PBR 材质。 */
export function glacierCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'color', 0, 0.1)
  const scaled = g.node('product', 1, 0.1, { signature: 'color', params: { b: [3.2, 3.2, 3.2] } })
  const voronoi = g.node('voronoiNoise', 2, 0.1, { signature: 'color', params: { jitter: 0.88 } })
  const ramp = g.node('ramp', 3, 0.0, {
    params: { shadow: '#112b31', mid: '#3f8d89', highlight: '#ceecd1', contrast: 1.12 },
  })
  const output = g.aggOutput(4, 0.1)

  g.link(coordIn, scaled, 'a')
  g.link(scaled, voronoi, 'coord')
  g.link(voronoi, ramp, 'factor', 'f1')
  g.link(ramp, output, 'color')
  g.link(voronoi, output, 'height', 'f1')

  return buildAggregateShaderPayload({
    id: 'glacier-cells',
    name: '冰川晶胞',
    en: 'Glacial Cells',
    color: '#9acbbb',
    description: '基于三维几何坐标计算 3D Voronoi 最近距离 F1，无缝输出冷色冰川色带与高度响应。',
    innerGraph: g.build(),
    coordKind: 'position',
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: { scale: -0.3, offset: 0.48, metallic: 0.08, normalStrength: 1.15 },
  })
}

/** AGG—003 靛蓝晶脉：提取 Voronoi F2 − F1 差值勾勒锐利晶格脉络聚合节点。 */
export function indigoCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'uv', 0, 0.1)
  const trs = g.node('transformMatrix', 0, 1.0, { params: { scale: [6, 6], rotation: 24 } })
  const xform = g.node('transform', 1, 0.2)
  const cells = g.node('voronoiNoise', 2, 0.2, { params: { jitter: 0.9 } })
  const edgeDiff = g.node('subtract', 3, 0.2)
  const ramp = g.node('ramp', 4, 0.0, {
    params: { shadow: '#1b1a38', mid: '#5c5491', highlight: '#d2bcee', contrast: 1.5 },
  })
  const output = g.aggOutput(5, 0.2)

  g.link(coordIn, xform, 'coord')
  g.link(trs, xform, 'matrix')
  g.link(xform, cells, 'coord')
  g.link(cells, edgeDiff, 'a', 'f2')
  g.link(cells, edgeDiff, 'b', 'f1')
  g.link(edgeDiff, ramp, 'factor')
  g.link(ramp, output, 'color')
  g.link(edgeDiff, output, 'height')

  return buildAggregateShaderPayload({
    id: 'indigo-veins',
    name: '靛蓝晶脉',
    en: 'Indigo Veins',
    color: '#a9a7d4',
    description: '旋转缩放坐标后求取 Voronoi F2 − F1 晶界距离，输出靛蓝矿物色带与微表面粗糙度高度场。',
    innerGraph: g.build(),
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: { scale: -0.38, offset: 0.62, metallic: 0.14, normalStrength: 1.25 },
  })
}

/** AGG—004 流光柏林：时间标量驱动三维几何坐标漂移采样 3D 柏林噪声的动态聚合节点。 */
export function pulseCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'color', 0, 0.0)
  const timeIn = g.aggInput('time', 'scalar', 0, 1.1)
  const scaled = g.node('product', 1, 0.0, { signature: 'color', params: { b: [2.8, 2.8, 2.8] } })
  const driftY = g.node('product', 1, 0.9, { params: { b: 0.55 } })
  const driftZ = g.node('product', 1, 1.7, { params: { b: 0.35 } })
  const shift = g.node('combine', 2, 1.1, { signature: 'color', params: { a: 0 } })
  const movedCoord = g.node('add', 3, 0.2, { signature: 'color' })
  const perlin = g.node('perlinNoise', 4, 0.2, { signature: 'color' })
  const ramp = g.node('ramp', 5, 0.0, {
    params: {
      shadow: '#211535',
      mid: '#a3366c',
      highlight: '#ffbc92',
      contrast: 1.25,
    },
  })
  const output = g.aggOutput(6, 0.2)

  g.link(coordIn, scaled, 'a')
  g.link(timeIn, driftY, 'a')
  g.link(timeIn, driftZ, 'a')
  g.link(driftY, shift, 'b')
  g.link(driftZ, shift, 'c')
  g.link(scaled, movedCoord, 'a')
  g.link(shift, movedCoord, 'b')
  g.link(movedCoord, perlin, 'coord')
  g.link(perlin, ramp, 'factor')
  g.link(ramp, output, 'color')
  g.link(perlin, output, 'height')

  return buildAggregateShaderPayload({
    id: 'neon-perlin',
    name: '流光柏林',
    en: 'Neon Perlin',
    color: '#f6919f',
    description: '以时间标量沿三维几何坐标连续漂移采样 3D 柏林噪声，同步输出颜色与高度无缝驱动 3D 着色器。',
    innerGraph: g.build(),
    coordKind: 'position',
    timeSpeed: 1,
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: {
      scale: -0.28,
      offset: 0.44,
      metallic: 0.2,
      normalStrength: 0.95,
      emissiveIntensity: 0.48,
    },
  })
}
