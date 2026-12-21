import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitAndNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitAnd',
  label: '按位与',
  name: '&',
  group: bitMathGroup,
  search: ['整数与位运算', '比较与逻辑', '按位与', '非短路与', '&'],
  types: ['<N extends GenDim, T extends Int | bool>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  wgsl: '(a & b)',
})
