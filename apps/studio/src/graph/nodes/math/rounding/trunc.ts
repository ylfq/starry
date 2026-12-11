import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const truncNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.trunc',
  label: '向零取整',
  name: 'trunc',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 1.75 } },
  wgsl: 'trunc(a)',
})
