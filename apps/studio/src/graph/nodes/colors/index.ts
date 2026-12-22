/** 「颜色处理」分类内建节点汇总出口（混合、正片叠底、色带渐变、HSV 调节）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { hsvNode } from './hsv'
import { mixNode } from './mix'
import { multiplyNode } from './multiply'
import { rampNode } from './ramp'

/** 颜色处理类内建节点定义列表。 */
export const colorNodes: readonly NodeDefinition[] = [rampNode, mixNode, multiplyNode, hsvNode]
