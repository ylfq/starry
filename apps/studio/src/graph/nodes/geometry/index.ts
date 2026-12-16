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

export {
  attributeNode,
  cameraInfoNode,
  fresnelNode,
  frontFacingNode,
  normalNode,
  positionNode,
  tangentNode,
  varyingBridgeNode,
  vertexColorNode,
  vertexIndexNode,
}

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
