import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack2x16unormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack2x16unorm',
  label: '解包归一化向量',
  name: 'unpack2x16unorm',
  group: packingMathGroup,
  types: ['(a: u32): vec<2, f32>'],
  params: { a: { default: 0 } },
  wgsl: 'unpack2x16unorm(a)',
})
