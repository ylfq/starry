import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const powNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pow',
  label: '幂',
  name: 'pow',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 }, b: { default: 2 } },
  wgsl: 'pow(a, b)',
})
