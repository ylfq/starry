/** 「基础输入」分类内建节点汇总出口（UV、时间、标量/类型常量与 Uniform）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { timeNode } from './time'
import { typedValueNode } from './typedValue'
import { uniformInputNode } from './uniform'
import { uvNode } from './uv'
import { valueNode } from './value'

/** 基础输入类内建节点定义列表。 */
export const inputNodes: readonly NodeDefinition[] = [
  uvNode,
  timeNode,
  valueNode,
  typedValueNode,
  uniformInputNode,
]
