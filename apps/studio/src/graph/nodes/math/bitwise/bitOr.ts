import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitOrNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitOr',
  label: '按位或',
  name: '|',
  group: bitMathGroup,
  search: ['整数与位运算', '比较与逻辑', '按位或', '非短路或', '|'],
  types: ['<N extends GenDim, T extends Int | bool>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  wgsl: '(a | b)',
})
