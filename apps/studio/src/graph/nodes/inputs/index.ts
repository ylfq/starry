/** 「基础输入」分类内建节点汇总出口（UV、时间、视口信息、多态常量与自定义输入）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { timeNode } from './time'
import { typedValueNode } from './typedValue'
import { uniformInputNode } from './uniform'
import { uvNode } from './uv'
import { viewportInfoNode } from './viewportInfo'

/** 基础输入类内建节点定义列表。 */
export const inputNodes: readonly NodeDefinition[] = [
  uvNode,
  timeNode,
  viewportInfoNode,
  typedValueNode,
  uniformInputNode,
]
