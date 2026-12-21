import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const frexpExpNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.frexpExp',
  label: '浮点指数',
  name: 'frexp · exp',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, i32>'],
  params: { a: { default: 6 } },
  wgsl: 'frexp(a).exp',
})
