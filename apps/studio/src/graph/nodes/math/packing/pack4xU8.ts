import { components } from '../../../../math'
import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup, shaderPack } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const pack4xU8Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.pack4xU8',
  label: '打包整数',
  name: 'pack4xU8',
  group: packingMathGroup,
  types: ['(a: vec<4, u32>): u32'],
  params: { a: { default: [1, 2, 3, 4] } },
  wgsl: shaderPack(components.map(lane => `a.${lane}`), 8),
})
