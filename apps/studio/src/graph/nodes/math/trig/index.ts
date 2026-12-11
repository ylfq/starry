import type { NodeDefinition } from '../../../GraphTypes'
import { sinNode } from './sin'
import { cosNode } from './cos'
import { tanNode } from './tan'
import { asinNode } from './asin'
import { acosNode } from './acos'
import { atanNode } from './atan'
import { atan2Node } from './atan2'
import { sinhNode } from './sinh'
import { coshNode } from './cosh'
import { tanhNode } from './tanh'
import { asinhNode } from './asinh'
import { acoshNode } from './acosh'
import { atanhNode } from './atanh'
import { degreesNode } from './degrees'
import { radiansNode } from './radians'

export {
  sinNode,
  cosNode,
  tanNode,
  asinNode,
  acosNode,
  atanNode,
  atan2Node,
  sinhNode,
  coshNode,
  tanhNode,
  asinhNode,
  acoshNode,
  atanhNode,
  degreesNode,
  radiansNode,
}

export const trigNodes: readonly NodeDefinition[] = [
  sinNode,
  cosNode,
  tanNode,
  asinNode,
  acosNode,
  atanNode,
  atan2Node,
  sinhNode,
  coshNode,
  tanhNode,
  asinhNode,
  acoshNode,
  atanhNode,
  degreesNode,
  radiansNode,
]
