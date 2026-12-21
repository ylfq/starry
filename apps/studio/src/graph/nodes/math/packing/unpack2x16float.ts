import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack2x16floatNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack2x16float',
  label: '解包半精度浮点数',
  name: 'unpack2x16float',
  group: packingMathGroup,
  types: ['(a: u32): vec<2, f32>'],
  params: { a: { default: 0x38003c00 } },
  wgsl: 'unpack2x16float(a)',
})
