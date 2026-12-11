import { components } from '../../../../math'
import type { NodeDefinition } from '../../../GraphTypes'
import { packingMathGroup, shaderPart } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const unpack4xU8Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.unpack4xU8',
  label: '解包整数',
  name: 'unpack4xU8',
  group: packingMathGroup,
  types: ['(a: u32): vec<4, u32>'],
  params: { a: { default: 0x04030201 } },
  wgsl: `vec4<u32>(${components.map((_, i) => shaderPart(i, 8, false)).join(', ')})`,
})
