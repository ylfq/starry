import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const dot4I8PackedNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.dot4I8Packed',
  label: '四通道点积 · i8',
  name: 'dot4I8Packed',
  group: bitMathGroup,
  types: ['(a: u32, b: u32): i32'],
  params: { a: { default: 0x01020304 }, b: { default: 0x02030405 } },
})
