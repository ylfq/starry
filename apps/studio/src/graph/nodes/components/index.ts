import type { NodeDefinition } from '../../GraphTypes'
import { combineNode } from './combine'
import { combineMatrixNode } from './combineMatrix'
import { splitNode } from './split'
import { splitMatrixNode } from './splitMatrix'

export { combineMatrixNode, combineNode, splitMatrixNode, splitNode }

export const componentNodes: readonly NodeDefinition[] = [combineNode, combineMatrixNode, splitNode, splitMatrixNode]
