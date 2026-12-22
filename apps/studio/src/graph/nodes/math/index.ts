/** 「WGSL 数学运算」全量内建节点汇总出口（按 11 个运算子模块与区间重映射节点装配）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { arithmeticNodes } from './arithmetic'
import { bitwiseNodes } from './bitwise'
import { conversionNodes } from './conversion'
import { exponentialNodes } from './exponential'
import { interpolationNodes } from './interpolation'
import { logicNodes } from './logic'
import { mapRangeNode } from './mapRange'
import { matrixNodes } from './matrix'
import { packingNodes } from './packing'
import { roundingNodes } from './rounding'
import { trigNodes } from './trig'
import { vectorNodes } from './vector'

/** 全量 WGSL 数学与逻辑运算节点定义列表。 */
export const mathNodes: readonly NodeDefinition[] = [
  ...arithmeticNodes,
  ...trigNodes,
  ...exponentialNodes,
  ...interpolationNodes,
  mapRangeNode,
  ...roundingNodes,
  ...logicNodes,
  ...bitwiseNodes,
  ...vectorNodes,
  ...conversionNodes,
  ...matrixNodes,
  ...packingNodes,
]
