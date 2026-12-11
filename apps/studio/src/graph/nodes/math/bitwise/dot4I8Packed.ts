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
  wgsl: `var result: i32 = 0;
     for (var shift = 0u; shift < 32u; shift += 8u) { result += (bitcast<i32>(((a >> shift) & 255u) << 24u) >> 24u) * (bitcast<i32>(((b >> shift) & 255u) << 24u) >> 24u); } return result;`,
  wgslBody: true,
})
