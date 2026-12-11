import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack2x16floatNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack2x16float',
  label: '打包半精度浮点数',
  name: 'pack2x16float',
  group: packingMathGroup,
  types: ['(a: vec<2, f32>): u32'],
  params: { a: { default: [1, 0.5] } },
  wgsl: 'pack2x16float(a)',
})
