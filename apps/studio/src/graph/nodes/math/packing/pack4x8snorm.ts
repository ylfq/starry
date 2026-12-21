import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack4x8snormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack4x8snorm',
  label: '打包归一化向量',
  name: 'pack4x8snorm',
  group: packingMathGroup,
  types: ['(a: vec<4, f32>): u32'],
  params: { a: { default: 0.5 } },
  wgsl: 'pack4x8snorm(a)',
})
