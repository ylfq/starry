import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const firstLeadingBitNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.firstLeadingBit',
  label: '最高有效位',
  name: 'firstLeadingBit',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'firstLeadingBit(a)',
})
