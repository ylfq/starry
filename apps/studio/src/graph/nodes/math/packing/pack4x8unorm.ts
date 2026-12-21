import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack4x8unormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack4x8unorm',
  label: '打包归一化向量',
  name: 'pack4x8unorm',
  group: packingMathGroup,
  types: ['(a: vec<4, f32>): u32'],
  params: { a: { default: 0.5 } },
  wgsl: 'pack4x8unorm(a)',
})
