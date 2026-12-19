import type { NodeDefinition } from '../GraphTypes'
import { aggregateInputNode, aggregateOutputNode } from './aggregateAnchors'
import { colorNodes } from './colors'
import { componentNodes } from './components'
import { geometryNodes } from './geometry'
import { inputNodes } from './inputs'
import { materialNodes } from './material'
import { materialOutputNode } from './materialOutput'
import {
  shaderMaterialNodes,
  visiblePhysicalInputKeys,
  visiblePhysicalSections,
} from './materials'
import { mathNodes } from './math'
import { mrtOutputNode } from './mrtOutput'
import { noiseNodes } from './noise'
import { spaceNodes } from './space'
import { transformNodes } from './transform'
import { vertexOutputNode } from './vertexOutput'

export {
  aggregateInputNode,
  aggregateOutputNode,
  colorNodes,
  componentNodes,
  geometryNodes,
  inputNodes,
  materialNodes,
  materialOutputNode,
  mathNodes,
  mrtOutputNode,
  noiseNodes,
  shaderMaterialNodes,
  spaceNodes,
  transformNodes,
  vertexOutputNode,
  visiblePhysicalInputKeys,
  visiblePhysicalSections,
}

/** 所有节点均按单个节点/重载族拆分并经由各层 index 汇总为全局唯一注册清单。 */
export const allNodes: readonly NodeDefinition[] = [
  ...inputNodes,
  ...geometryNodes,
  ...spaceNodes,
  ...transformNodes,
  ...noiseNodes,
  ...colorNodes,
  ...materialNodes,
  ...shaderMaterialNodes,
  materialOutputNode,
  mrtOutputNode,
  vertexOutputNode,
  aggregateInputNode,
  aggregateOutputNode,
  ...componentNodes,
  ...mathNodes,
]
