/** 「坐标空间变换」分类内建节点汇总出口（本地/世界/观察空间互转、裁剪空间与切线空间）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { spaceTransformNode } from './spaceTransforms'
import { tangentTransformNode } from './tangentTransform'
import { toClipSpaceNode } from './toClipSpace'

/** 坐标空间变换类内建节点定义列表。 */
export const spaceNodes: readonly NodeDefinition[] = [
  spaceTransformNode,
  toClipSpaceNode,
  tangentTransformNode,
]
