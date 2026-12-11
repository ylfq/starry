import type { NodeDefinition } from '../GraphTypes'
import { colorNodes } from './colors'
import { componentNodes } from './components'
import { inputNodes } from './inputs'
import { mathNodes } from './math'
import { noiseNodes } from './noise'
import { outputNode } from './output'
import { transformNodes } from './transform'

export { colorNodes, componentNodes, inputNodes, mathNodes, noiseNodes, outputNode, transformNodes }

/** 所有节点均按单个节点/重载族拆分并经由各层 index 汇总为全局唯一注册清单。 */
export const allNodes: readonly NodeDefinition[] = [
  ...inputNodes,
  ...transformNodes,
  ...noiseNodes,
  ...colorNodes,
  outputNode,
  ...componentNodes,
  ...mathNodes,
]
