/** 「坐标空间变换」分类内建节点汇总出口（本地/世界/观察/裁剪/切线空间互转）。 */

import type { NodeDefinition } from '../../GraphTypes'
import {
  localToViewNode,
  localToWorldNode,
  viewToWorldNode,
  worldToLocalNode,
  worldToViewNode,
} from './spaceTransforms'
import { tangentTransformNode } from './tangentTransform'
import { toClipSpaceNode } from './toClipSpace'

/** 坐标空间变换类内建节点定义列表。 */
export const spaceNodes: readonly NodeDefinition[] = [
  localToWorldNode,
  worldToLocalNode,
  localToViewNode,
  worldToViewNode,
  viewToWorldNode,
  toClipSpaceNode,
  tangentTransformNode,
]
