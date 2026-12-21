import type { NodeDefinition } from '../../GraphTypes'
import { arithmeticNodes } from './arithmetic'
import { bitwiseNodes } from './bitwise'
import { conversionNodes } from './conversion'
import { exponentialNodes } from './exponential'
import { interpolationNodes } from './interpolation'
import { logicNodes } from './logic'
import { matrixNodes } from './matrix'
import { packingNodes } from './packing'
import { roundingNodes } from './rounding'
import { trigNodes } from './trig'
import { vectorNodes } from './vector'

export {
  arithmeticNodes,
  bitwiseNodes,
  conversionNodes,
  exponentialNodes,
  interpolationNodes,
  logicNodes,
  matrixNodes,
  packingNodes,
  roundingNodes,
  trigNodes,
  vectorNodes,
}

export const mathNodes: readonly NodeDefinition[] = [
  ...arithmeticNodes,
  ...trigNodes,
  ...exponentialNodes,
  ...interpolationNodes,
  ...roundingNodes,
  ...logicNodes,
  ...bitwiseNodes,
  ...vectorNodes,
  ...conversionNodes,
  ...matrixNodes,
  ...packingNodes,
]
