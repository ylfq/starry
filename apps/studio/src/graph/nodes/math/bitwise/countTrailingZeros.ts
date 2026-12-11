import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const countTrailingZerosNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.countTrailingZeros',
  label: '尾随零计数',
  name: 'countTrailingZeros',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'countTrailingZeros(a)',
})
