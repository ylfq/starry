import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack4x8unormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack4x8unorm',
  label: '解包归一化向量',
  name: 'unpack4x8unorm',
  group: packingMathGroup,
  types: ['(a: u32): vec<4, f32>'],
  params: { a: { default: 0 } },
  wgsl: 'unpack4x8unorm(a)',
})
