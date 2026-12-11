import type { NodeDefinition } from '../../../GraphTypes'
import { addNode } from './add'
import { subtractNode } from './subtract'
import { productNode } from './product'
import { divideNode } from './divide'
import { remainderNode } from './remainder'
import { negateNode } from './negate'
import { absNode } from './abs'
import { signNode } from './sign'
import { fmaNode } from './fma'

export {
  addNode,
  subtractNode,
  productNode,
  divideNode,
  remainderNode,
  negateNode,
  absNode,
  signNode,
  fmaNode,
}

export const arithmeticNodes: readonly NodeDefinition[] = [
  addNode,
  subtractNode,
  productNode,
  divideNode,
  remainderNode,
  negateNode,
  absNode,
  signNode,
  fmaNode,
]
