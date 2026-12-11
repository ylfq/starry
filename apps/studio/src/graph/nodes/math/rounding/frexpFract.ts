import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const frexpFractNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.frexpFract',
  label: '浮点尾数',
  name: 'frexp · fract',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 6 } },
  wgsl: 'frexp(a).fract',
})
