import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const modfFractNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.modfFract',
  label: '带符号小数',
  name: 'modf · fract',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: -2.75 } },
  wgsl: 'modf(a).fract',
})
