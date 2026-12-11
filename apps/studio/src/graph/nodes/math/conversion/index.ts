import type { NodeDefinition } from '../../../GraphTypes'
import { typedValueNode } from './value'
import { splatNode } from './splat'
import { castF32Node } from './castF32'
import { castI32Node } from './castI32'
import { castU32Node } from './castU32'
import { castBoolNode } from './castBool'
import { bitcastF32Node } from './bitcastF32'
import { bitcastI32Node } from './bitcastI32'
import { bitcastU32Node } from './bitcastU32'

export {
  typedValueNode,
  splatNode,
  castF32Node,
  castI32Node,
  castU32Node,
  castBoolNode,
  bitcastF32Node,
  bitcastI32Node,
  bitcastU32Node,
}

export const conversionNodes: readonly NodeDefinition[] = [
  typedValueNode,
  splatNode,
  castF32Node,
  castI32Node,
  castU32Node,
  castBoolNode,
  bitcastF32Node,
  bitcastI32Node,
  bitcastU32Node,
]
