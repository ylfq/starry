/**
 * 经典入门材质案例节点图集合（流光柏林、冰川晶胞、靛蓝晶脉；琥珀单纯形复用 `defaultGraph`）。
 */

import { defaultGraph, type Graph } from '../graph'
import { COL_STEP, presetNode } from './GraphBuilder'

/** MAT—004 流光柏林：时间驱动变换矩阵平移采样 2D 柏林噪声。 */
export function pulseGraph(): Graph {
  const clock = presetNode('time', 0, 150)
  const rate = presetNode('product', 310, 150, { b: 0.35 })
  const shift = presetNode('combine', 620, 150, { a: 0, b: 0 })
  const uv = presetNode('uv', 930, 0)
  const trs = presetNode('transformMatrix', 930, 150, { scale: [5, 5] })
  const xform = presetNode('transform', 1240, 40)
  const perlin = presetNode('perlinNoise', 1550, 40)
  const ramp = presetNode('ramp', 1860, 0, {
    shadow: '#211535',
    mid: '#a3366c',
    highlight: '#ffbc92',
    contrast: 1.25,
  })
  const output = presetNode('output', 2170, 60)
  return {
    nodes: [clock, rate, shift, uv, trs, xform, perlin, ramp, output],
    edges: [
      { from: clock.id, to: rate.id, input: 'a' },
      { from: rate.id, to: shift.id, input: 'b' },
      { from: shift.id, to: trs.id, input: 'translate' },
      { from: uv.id, output: 'uv0', to: xform.id, input: 'coord' },
      { from: trs.id, to: xform.id, input: 'matrix' },
      { from: xform.id, to: perlin.id, input: 'coord' },
      { from: perlin.id, to: ramp.id, input: 'factor' },
      { from: ramp.id, to: output.id, input: 'surface' },
    ],
  }
}

/** MAT—002 冰川晶胞：以 Voronoi F1 最近距离映射冷色冰川色带。 */
export function glacierGraph(): Graph {
  const graph = defaultGraph()
  const trs = graph.nodes.find(n => n.kind === 'transformMatrix')!
  const base = graph.nodes.find(n => n.kind === 'simplexNoise')!
  const ramp = graph.nodes.find(n => n.kind === 'ramp')!
  Object.assign(trs.params, { scale: [7, 7] })
  const source = presetNode('voronoiNoise', base.x, base.y, { jitter: 0.88 })
  graph.nodes[graph.nodes.indexOf(base)] = source
  for (const edge of graph.edges) {
    if (edge.to === base.id) edge.to = source.id
    if (edge.from === base.id) {
      edge.from = source.id
      edge.output = 'f1'
    }
  }
  Object.assign(ramp.params, { shadow: '#112b31', mid: '#3f8d89', highlight: '#ceecd1', contrast: 1.08 })
  return graph
}

/** MAT—003 靛蓝晶脉：提取 Voronoi F2 与 F1 差值勾勒锐利晶格脉络。 */
export function indigoGraph(): Graph {
  const graph = defaultGraph()
  const trs = graph.nodes.find(n => n.kind === 'transformMatrix')!
  const base = graph.nodes.find(n => n.kind === 'simplexNoise')!
  const ramp = graph.nodes.find(n => n.kind === 'ramp')!
  const output = graph.nodes.find(n => n.kind === 'output')!
  Object.assign(trs.params, { scale: [6, 6], rotation: 24 })
  const cells = presetNode('voronoiNoise', base.x, base.y, { jitter: 0.9 })
  const edgeDiff = presetNode('subtract', base.x + COL_STEP, base.y + 20)
  ramp.x += COL_STEP
  output.x += COL_STEP
  graph.nodes[graph.nodes.indexOf(base)] = cells
  graph.nodes.splice(graph.nodes.indexOf(ramp), 0, edgeDiff)
  graph.edges = graph.edges.filter(e => e.from !== base.id && e.to !== base.id)
  graph.edges.push(
    { from: 'transform-1', to: cells.id, input: 'coord' },
    { from: cells.id, output: 'f2', to: edgeDiff.id, input: 'a' },
    { from: cells.id, output: 'f1', to: edgeDiff.id, input: 'b' },
    { from: edgeDiff.id, to: ramp.id, input: 'factor' },
  )
  Object.assign(ramp.params, { shadow: '#1b1a38', mid: '#5c5491', highlight: '#d2bcee', contrast: 1.5 })
  return graph
}
