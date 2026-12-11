import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const countOneBitsNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.countOneBits',
  label: '置位数',
  name: 'countOneBits',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'countOneBits(a)',
})
