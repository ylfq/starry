import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const reverseBitsNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.reverseBits',
  label: '位序反转',
  name: 'reverseBits',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'reverseBits(a)',
})
