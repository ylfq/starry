import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const inverseSqrtNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.inverseSqrt',
  label: '平方根倒数',
  name: 'inverseSqrt',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'inverseSqrt(a)',
})
