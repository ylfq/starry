import type { NodeDefinition } from '../../../GraphTypes'
import { expNode } from './exp'
import { exp2Node } from './exp2'
import { logNode } from './log'
import { log2Node } from './log2'
import { powNode } from './pow'
import { sqrtNode } from './sqrt'
import { inverseSqrtNode } from './inverseSqrt'

export {
  expNode,
  exp2Node,
  logNode,
  log2Node,
  powNode,
  sqrtNode,
  inverseSqrtNode,
}

export const exponentialNodes: readonly NodeDefinition[] = [
  expNode,
  exp2Node,
  logNode,
  log2Node,
  powNode,
  sqrtNode,
  inverseSqrtNode,
]
