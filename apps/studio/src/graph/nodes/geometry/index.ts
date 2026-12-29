/** 「几何与渲染上下文」分类内建节点汇总出口（网格几何、相机参数、模型信息、菲涅尔、自定义几何属性与插值）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { attributeNode } from './attribute'
import { cameraInfoNode } from './cameraInfo'
import { fresnelNode } from './fresnel'
import { geometryNode } from './geometry'
import { modelInfoNode } from './modelInfo'
import { varyingBridgeNode } from './varying'

/** 几何与渲染上下文类内建节点定义列表。 */
export const geometryNodes: readonly NodeDefinition[] = [
  geometryNode,
  cameraInfoNode,
  modelInfoNode,
  fresnelNode,
  attributeNode,
  varyingBridgeNode,
]
