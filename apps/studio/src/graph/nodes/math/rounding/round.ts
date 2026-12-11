import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const roundNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.round',
  label: '就近取偶',
  name: 'round',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 2.5 } },
  wgsl: 'round(a)',
})
