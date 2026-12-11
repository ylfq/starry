import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const tanhNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.tanh',
  label: '双曲正切',
  name: 'tanh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'tanh(a)',
})
