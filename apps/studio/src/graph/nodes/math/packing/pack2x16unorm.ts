import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack2x16unormNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack2x16unorm',
  label: '打包归一化向量',
  name: 'pack2x16unorm',
  group: packingMathGroup,
  types: ['(a: vec<2, f32>): u32'],
  params: { a: { default: 0.5 } },
  wgsl: 'pack2x16unorm(a)',
})
