import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const atanNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.atan',
  label: '反正切',
  name: 'atan',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'atan(a)',
})
