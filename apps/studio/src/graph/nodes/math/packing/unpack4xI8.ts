import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack4xI8Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack4xI8',
  label: '解包整数',
  name: 'unpack4xI8',
  group: packingMathGroup,
  types: ['(a: u32): vec<4, i32>'],
  params: { a: { default: 0x04030201 } },
})
