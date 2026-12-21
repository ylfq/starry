import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const modfWholeNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.modfWhole',
  label: '整数部分',
  name: 'modf · whole',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: -2.75 } },
  wgsl: 'modf(a).whole',
})
