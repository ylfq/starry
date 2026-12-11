import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const dot4U8PackedNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.dot4U8Packed',
  label: '四通道点积 · u8',
  name: 'dot4U8Packed',
  group: bitMathGroup,
  types: ['(a: u32, b: u32): u32'],
  params: { a: { default: 0x01020304 }, b: { default: 0x02030405 } },
  wgsl: `var result: u32 = 0;
     for (var shift = 0u; shift < 32u; shift += 8u) { result += ((a >> shift) & 255u) * ((b >> shift) & 255u); } return result;`,
  wgslBody: true,
})
