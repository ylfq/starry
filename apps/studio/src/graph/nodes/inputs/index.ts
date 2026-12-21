import type { NodeDefinition } from '../../GraphTypes'
import { timeNode } from './time'
import { uniformInputNode } from './uniform'
import { uvNode } from './uv'
import { valueNode } from './value'

export { timeNode, uniformInputNode, uvNode, valueNode }

export const inputNodes: readonly NodeDefinition[] = [
  uvNode,
  timeNode,
  valueNode,
  uniformInputNode,
]
