import type { NodeDefinition } from '../../../GraphTypes'
import { eqNode } from './eq'
import { notEqualNode } from './notEqual'
import { lessThanNode } from './lessThan'
import { lessEqualNode } from './lessEqual'
import { greaterThanNode } from './greaterThan'
import { greaterEqualNode } from './greaterEqual'
import { logicalNotNode } from './logicalNot'
import { logicalAndNode } from './logicalAnd'
import { logicalOrNode } from './logicalOr'
import { allNode } from './all'
import { anyNode } from './any'
import { selectNode } from './select'

export {
  eqNode,
  notEqualNode,
  lessThanNode,
  lessEqualNode,
  greaterThanNode,
  greaterEqualNode,
  logicalNotNode,
  logicalAndNode,
  logicalOrNode,
  allNode,
  anyNode,
  selectNode,
}

export const logicNodes: readonly NodeDefinition[] = [
  eqNode,
  notEqualNode,
  lessThanNode,
  lessEqualNode,
  greaterThanNode,
  greaterEqualNode,
  logicalNotNode,
  logicalAndNode,
  logicalOrNode,
  allNode,
  anyNode,
  selectNode,
]
