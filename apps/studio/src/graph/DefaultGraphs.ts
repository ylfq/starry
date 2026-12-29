/**
 * 工作室内置默认起步材质节点图构造器（常规单目标材质与多渲染目标 MRT 材质共用基础子图）。
 */

import type { Edge, GNode, Graph, Kind, Params } from './GraphTypes'
import { makeNode } from './NodeCatalog'

function initialNode(kind: Kind, x: number, y: number, overrides?: Params, signature?: string): GNode {
  const base = makeNode(kind, x, y, signature)
  return {
    ...base,
    id: `${kind}-1`,
    params: { ...base.params, ...overrides },
  }
}

function buildDefaultMaterialBase(): { nodes: GNode[]; edges: Edge[] } {
  return {
    nodes: [
      initialNode('geometry', -260, 50),
      initialNode('spaceTransform', 0, 50, { fromSpace: 'local', toSpace: 'world', mode: 'point' }),
      initialNode('product', 250, 50, { b: 2.8 }),
      initialNode('voronoiNoise', 510, 50, { jitter: 0.92, seed: 7 }, 'color'),
      initialNode('ramp', 820, -90, {
        shadow: '#1e2528',
        mid: '#4d6c64',
        highlight: '#b8e0ce',
        contrast: 1.25,
      }),
      initialNode('heightToNormal', 820, 80, { strength: 1.35 }),
      initialNode('mapRange', 820, 230, { fromMin: 0, fromMax: 1, toMin: 0.65, toMax: 0.14 }),
      initialNode('standardMaterial', 1140, -10, {
        metallic: 0.28,
        normalScale: 1.15,
      }),
    ],
    edges: [
      { from: 'geometry-1', output: 'position', to: 'spaceTransform-1', input: 'coord' },
      { from: 'spaceTransform-1', to: 'product-1', input: 'a' },
      { from: 'product-1', to: 'voronoiNoise-1', input: 'coord' },
      { from: 'voronoiNoise-1', output: 'f1', to: 'ramp-1', input: 'factor' },
      { from: 'voronoiNoise-1', output: 'f1', to: 'heightToNormal-1', input: 'height' },
      { from: 'voronoiNoise-1', output: 'f1', to: 'mapRange-1', input: 'value' },
      { from: 'ramp-1', to: 'standardMaterial-1', input: 'baseColor' },
      { from: 'heightToNormal-1', to: 'standardMaterial-1', input: 'normal' },
      { from: 'mapRange-1', to: 'standardMaterial-1', input: 'roughness' },
    ],
  }
}

/** 构造常规单目标材质输出的基础起步节点图（`standardMaterial` 输出颜色连接至常规 `materialOutput`）。 */
export function defaultMaterialGraph(): Graph {
  const base = buildDefaultMaterialBase()
  return {
    nodes: [...base.nodes, initialNode('materialOutput', 1460, 40)],
    edges: [...base.edges, { from: 'standardMaterial-1', to: 'materialOutput-1', input: 'color' }],
  }
}

/** 构造多渲染目标 MRT 材质输出的基础起步节点图（`standardMaterial` 输出颜色连接至 `mrtOutput` 并附带三路 G-Buffer）。 */
export function defaultMrtMaterialGraph(): Graph {
  const base = buildDefaultMaterialBase()
  return {
    nodes: [
      ...base.nodes,
      initialNode('mrtOutput', 1460, 40, {
        mrt1Space: 'linear',
        mrt2Space: 'linear',
        mrt3Space: 'linear',
      }),
    ],
    edges: [
      ...base.edges,
      { from: 'standardMaterial-1', to: 'mrtOutput-1', input: 'color' },
      { from: 'heightToNormal-1', to: 'mrtOutput-1', input: 'mrt1' },
      { from: 'ramp-1', to: 'mrtOutput-1', input: 'mrt2' },
      { from: 'mapRange-1', to: 'mrtOutput-1', input: 'mrt3' },
    ],
  }
}
