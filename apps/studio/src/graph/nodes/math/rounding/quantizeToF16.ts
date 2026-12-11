import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const quantizeToF16Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.quantizeToF16',
  label: '半精度量化',
  name: 'quantizeToF16',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.3333 } },
  wgsl: 'quantizeToF16(a)',
})
