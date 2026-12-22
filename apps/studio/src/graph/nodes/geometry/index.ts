/** 「几何与渲染上下文」分类内建节点汇总出口（位置、法线、切线、顶点色、索引、相机、正背面、菲涅尔、属性与插值）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { attributeNode } from './attribute'
import { cameraInfoNode } from './cameraInfo'
import { fresnelNode } from './fresnel'
import { frontFacingNode } from './frontFacing'
import { normalNode } from './normal'
import { positionNode } from './position'
import { tangentNode } from './tangent'
import { varyingBridgeNode } from './varying'
import { vertexColorNode } from './vertexColor'
import { vertexIndexNode } from './vertexIndex'

/** 几何与渲染上下文类内建节点定义列表。 */
export const geometryNodes: readonly NodeDefinition[] = [
  positionNode,
  normalNode,
  tangentNode,
  cameraInfoNode,
  fresnelNode,
  frontFacingNode,
  vertexColorNode,
  vertexIndexNode,
  attributeNode,
  varyingBridgeNode,
]
