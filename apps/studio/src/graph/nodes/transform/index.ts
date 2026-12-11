import type { NodeDefinition } from '../../GraphTypes'
import { transformNode } from './transform'
import { transformMatrixNode } from './transformMatrix'

export { transformMatrixNode, transformNode }

export const transformNodes: readonly NodeDefinition[] = [transformMatrixNode, transformNode]
