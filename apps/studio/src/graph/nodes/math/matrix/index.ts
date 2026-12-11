import type { NodeDefinition } from '../../../GraphTypes'
import { matrixColumnNode } from './column'
import { matrixTransposeNode } from './transpose'
import { matrixDeterminantNode } from './determinant'

export {
  matrixColumnNode,
  matrixTransposeNode,
  matrixDeterminantNode,
}

export const matrixNodes: readonly NodeDefinition[] = [
  matrixColumnNode,
  matrixTransposeNode,
  matrixDeterminantNode,
]
