import type { NodeDefinition } from '../../GraphTypes'
import { perlinNoiseNode } from './perlin'
import { simplexNoiseNode } from './simplex'
import { valueNoiseNode } from './value'
import { voronoiNoiseNode } from './voronoi'
import { whiteNoiseNode } from './white'

export { perlinNoiseNode, simplexNoiseNode, valueNoiseNode, voronoiNoiseNode, whiteNoiseNode }

export const noiseNodes: readonly NodeDefinition[] = [
  whiteNoiseNode,
  valueNoiseNode,
  perlinNoiseNode,
  simplexNoiseNode,
  voronoiNoiseNode,
]
