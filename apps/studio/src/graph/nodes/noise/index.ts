/** 「程序化噪声」分类内建节点汇总出口（白噪声、值噪声、柏林、单纯形与细胞噪声）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { perlinNoiseNode, simplexNoiseNode, valueNoiseNode, whiteNoiseNode } from './standardNoises'
import { voronoiNoiseNode } from './voronoi'

/** 2D/3D 程序化噪声类内建节点定义列表。 */
export const noiseNodes: readonly NodeDefinition[] = [
  whiteNoiseNode,
  valueNoiseNode,
  perlinNoiseNode,
  simplexNoiseNode,
  voronoiNoiseNode,
]
