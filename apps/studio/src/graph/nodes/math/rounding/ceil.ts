import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const ceilNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.ceil',
  label: '向上取整',
  name: 'ceil',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'ceil(a)',
})
