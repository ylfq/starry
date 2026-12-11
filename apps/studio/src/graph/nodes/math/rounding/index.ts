import type { NodeDefinition } from '../../../GraphTypes'
import { floorNode } from './floor'
import { ceilNode } from './ceil'
import { truncNode } from './trunc'
import { roundNode } from './round'
import { fractNode } from './fract'
import { ldexpNode } from './ldexp'
import { frexpFractNode } from './frexpFract'
import { frexpExpNode } from './frexpExp'
import { modfFractNode } from './modfFract'
import { modfWholeNode } from './modfWhole'
import { quantizeToF16Node } from './quantizeToF16'

export {
  floorNode,
  ceilNode,
  truncNode,
  roundNode,
  fractNode,
  ldexpNode,
  frexpFractNode,
  frexpExpNode,
  modfFractNode,
  modfWholeNode,
  quantizeToF16Node,
}

export const roundingNodes: readonly NodeDefinition[] = [
  floorNode,
  ceilNode,
  truncNode,
  roundNode,
  fractNode,
  ldexpNode,
  frexpFractNode,
  frexpExpNode,
  modfFractNode,
  modfWholeNode,
  quantizeToF16Node,
]
