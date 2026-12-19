/**
 * 基础聚合节点着色器案例集合（琥珀单纯形、冰川晶胞、靛蓝晶脉、流光柏林）。
 * 演示以纯运算自定义聚合节点替代程序化纹理，并可同时输出颜色与高度供 3D 着色器复用。
 */

import { buildAggregateShaderPayload, GraphBuilder, type ShowcasePayload } from './GraphBuilder'

/** AGG—001 琥珀单纯形：可复用 2D 单纯形色带聚合节点驱动 3D Standard PBR 材质。 */
export function amberCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'uv', 0, 0.1)
  const trs = g.node('transformMatrix', 0, 1.0, { params: { scale: [5, 5] } })
  const xform = g.node('transform', 1, 0.2)
  const simplex = g.node('simplexNoise', 2, 0.2)
  const ramp = g.node('ramp', 3, 0.0, { params: { contrast: 1.2 } })
  const output = g.aggOutput(4, 0.2)

  g.link(coordIn, xform, 'coord')
  g.link(trs, xform, 'matrix')
  g.link(xform, simplex, 'coord')
  g.link(simplex, ramp, 'factor')
  g.link(ramp, output, 'color')
  g.link(simplex, output, 'height')

  return buildAggregateShaderPayload({
    id: 'amber-simplex',
    name: '琥珀单纯形',
    en: 'Amber Simplex',
    color: '#d5a76b',
    description: '接收二维坐标执行 TRS 变换与单纯形噪声采样，同时输出琥珀色带颜色与标量高度场。',
    innerGraph: g.build(),
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: { scale: -0.34, offset: 0.56, metalness: 0.05 },
  })
}

/** AGG—002 冰川晶胞：以 Voronoi F1 最近距离构建冰晶聚合节点并驱动 3D PBR 材质。 */
export function glacierCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'uv', 0, 0.1)
  const trs = g.node('transformMatrix', 0, 1.0, { params: { scale: [7, 7] } })
  const xform = g.node('transform', 1, 0.2)
  const voronoi = g.node('voronoiNoise', 2, 0.2, { params: { jitter: 0.88 } })
  const ramp = g.node('ramp', 3, 0.0, {
    params: { shadow: '#112b31', mid: '#3f8d89', highlight: '#ceecd1', contrast: 1.08 },
  })
  const output = g.aggOutput(4, 0.2)

  g.link(coordIn, xform, 'coord')
  g.link(trs, xform, 'matrix')
  g.link(xform, voronoi, 'coord')
  g.link(voronoi, ramp, 'factor', 'f1')
  g.link(ramp, output, 'color')
  g.link(voronoi, output, 'height', 'f1')

  return buildAggregateShaderPayload({
    id: 'glacier-cells',
    name: '冰川晶胞',
    en: 'Glacial Cells',
    color: '#9acbbb',
    description: '基于 Voronoi 最近距离 F1 计算冷色冰川色带与高度响应，可自由接入任意 3D 材质着色器。',
    innerGraph: g.build(),
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: { scale: -0.3, offset: 0.48, metalness: 0.08 },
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
    roughnessMap: { scale: -0.38, offset: 0.62, metalness: 0.14 },
  })
}

/** AGG—004 流光柏林：时间标量驱动变换矩阵平移采样 2D 柏林噪声的动态聚合节点。 */
export function pulseCase(): ShowcasePayload {
  const g = new GraphBuilder()
  const coordIn = g.aggInput('coord', 'uv', 0, 0.1)
  const timeIn = g.aggInput('time', 'scalar', 0, 0.9)
  const rate = g.node('product', 1, 0.9, { params: { b: 0.35 } })
  const shift = g.node('combine', 2, 0.9, { params: { a: 0, b: 0 } })
  const trs = g.node('transformMatrix', 3, 0.9, { params: { scale: [5, 5] } })
  const xform = g.node('transform', 4, 0.2)
  const perlin = g.node('perlinNoise', 5, 0.2)
  const ramp = g.node('ramp', 6, 0.0, {
    params: {
      shadow: '#211535',
      mid: '#a3366c',
      highlight: '#ffbc92',
      contrast: 1.25,
    },
  })
  const output = g.aggOutput(7, 0.2)

  g.link(timeIn, rate, 'a')
  g.link(rate, shift, 'b')
  g.link(shift, trs, 'translate')
  g.link(coordIn, xform, 'coord')
  g.link(trs, xform, 'matrix')
  g.link(xform, perlin, 'coord')
  g.link(perlin, ramp, 'factor')
  g.link(ramp, output, 'color')

  return buildAggregateShaderPayload({
    id: 'neon-perlin',
    name: '流光柏林',
    en: 'Neon Perlin',
    color: '#f6919f',
    description: '以时间标量偏移 2D TRS 矩阵驱动柏林噪声连续流动，封装为可参数化驱动的自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 1,
    material: 'basic',
  })
}
