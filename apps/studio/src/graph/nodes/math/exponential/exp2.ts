import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const exp2Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.exp2',
  label: '二进制指数',
  name: 'exp2',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'exp2(a)',
})
