import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const asinhNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.asinh',
  label: '反双曲正弦',
  name: 'asinh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'asinh(a)',
})
