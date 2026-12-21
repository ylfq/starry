import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack2x16snormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack2x16snorm',
  label: '解包归一化向量',
  name: 'unpack2x16snorm',
  group: packingMathGroup,
  types: ['(a: u32): vec<2, f32>'],
  params: { a: { default: 0 } },
  wgsl: 'unpack2x16snorm(a)',
})
