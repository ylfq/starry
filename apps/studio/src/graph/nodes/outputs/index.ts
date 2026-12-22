/** 「管线输出」分类内建节点汇总出口（单目标材质输出、4 路 MRT 输出与顶点置换输出）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { aggregateInputNode, aggregateOutputNode } from './aggregateAnchors'
import { materialOutputNode } from './materialOutput'
import { mrtOutputNode } from './mrtOutput'
import { vertexOutputNode } from './vertexOutput'

/** 片元与顶点阶段管线输出节点定义列表。 */
export const outputNodes: readonly NodeDefinition[] = [
  materialOutputNode,
  mrtOutputNode,
  vertexOutputNode,
  aggregateInputNode,
  aggregateOutputNode,
]
