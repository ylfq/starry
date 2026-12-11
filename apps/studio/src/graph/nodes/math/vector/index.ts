import type { NodeDefinition } from '../../../GraphTypes'
import { elementNode } from './element'
import { dotNode } from './dot'
import { crossNode } from './cross'
import { lengthNode } from './length'
import { distanceNode } from './distance'
import { normalizeNode } from './normalize'
import { reflectNode } from './reflect'
import { refractNode } from './refract'
import { faceForwardNode } from './faceForward'

export {
  elementNode,
  dotNode,
  crossNode,
  lengthNode,
  distanceNode,
  normalizeNode,
  reflectNode,
  refractNode,
  faceForwardNode,
}

export const vectorNodes: readonly NodeDefinition[] = [
  elementNode,
  dotNode,
  crossNode,
  lengthNode,
  distanceNode,
  normalizeNode,
  reflectNode,
  refractNode,
  faceForwardNode,
]
