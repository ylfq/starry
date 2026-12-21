import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const atanhNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.atanh',
  label: '反双曲正切',
  name: 'atanh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'atanh(a)',
})
