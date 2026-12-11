import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const firstTrailingBitNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.firstTrailingBit',
  label: '最低有效位',
  name: 'firstTrailingBit',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: 'firstTrailingBit(a)',
})
