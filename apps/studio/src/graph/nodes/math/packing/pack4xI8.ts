import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack4xI8Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack4xI8',
  label: '打包整数',
  name: 'pack4xI8',
  group: packingMathGroup,
  types: ['(a: vec<4, i32>): u32'],
  params: { a: { default: [1, 2, 3, 4] } },
})
