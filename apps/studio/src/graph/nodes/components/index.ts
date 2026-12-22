/** 「分量与矩阵拆合」分类内建节点汇总出口（向量/矩阵组合与拆分）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { combineNode } from './combine'
import { combineMatrixNode } from './combineMatrix'
import { splitNode } from './split'
import { splitMatrixNode } from './splitMatrix'

/** 向量与矩阵拆合类内建节点定义列表。 */
export const componentNodes: readonly NodeDefinition[] = [combineNode, combineMatrixNode, splitNode, splitMatrixNode]
