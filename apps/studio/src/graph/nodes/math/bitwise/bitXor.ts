import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitXorNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitXor',
  label: '按位异或',
  name: '^',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  wgsl: '(a ^ b)',
})
