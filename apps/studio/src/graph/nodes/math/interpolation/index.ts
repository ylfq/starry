import type { NodeDefinition } from '../../../GraphTypes'
import { minNode } from './min'
import { maxNode } from './max'
import { clampNode } from './clamp'
import { mixMathNode } from './mix'
import { saturateNode } from './saturate'
import { stepNode } from './step'
import { smoothstepNode } from './smoothstep'

export {
  minNode,
  maxNode,
  clampNode,
  mixMathNode,
  saturateNode,
  stepNode,
  smoothstepNode,
}

export const interpolationNodes: readonly NodeDefinition[] = [
  minNode,
  maxNode,
  clampNode,
  mixMathNode,
  saturateNode,
  stepNode,
  smoothstepNode,
]
