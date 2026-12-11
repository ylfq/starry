import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const countLeadingZerosNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.countLeadingZeros',
  label: '前导零计数',
  name: 'countLeadingZeros',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'countLeadingZeros(a)',
})
