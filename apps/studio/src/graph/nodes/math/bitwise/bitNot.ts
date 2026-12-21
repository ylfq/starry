import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitNotNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitNot',
  label: '按位取反',
  name: '~',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  wgsl: '(~a)',
})
