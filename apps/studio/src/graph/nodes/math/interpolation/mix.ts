import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const mixMathNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.mix',
  label: '线性插值',
  name: 'mix',
  group: scalarMathGroup,
  nativeScalarInputs: [2],
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
  params: {
    a: { label: '起点', default: 0 },
    b: { label: '终点', default: 1 },
    c: { label: '权重', default: 0.5 },
  },
  wgsl: 'mix(a, b, c)',
})
