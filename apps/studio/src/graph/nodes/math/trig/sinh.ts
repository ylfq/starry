import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const sinhNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.sinh',
  label: '双曲正弦',
  name: 'sinh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'sinh(a)',
})
