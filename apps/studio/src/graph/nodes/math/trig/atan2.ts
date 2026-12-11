import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const atan2Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.atan2',
  label: '双参数反正切',
  name: 'atan2',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 }, b: { default: 2 } },
  wgsl: 'atan2(a, b)',
})
