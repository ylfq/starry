import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const greaterThanNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.greaterThan',
  label: '大于',
  name: '>',
  group: logicMathGroup,
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
  params: { a: { f32: 0.25 }, b: { f32: 0.5 } },
  wgsl: '(a > b)',
})
