import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const stepNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.step',
  label: '阶跃',
  name: 'step',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
  params: {
    a: { label: '边界', default: 0.5 },
    b: { label: '采样值', default: 0.75 },
  },
  wgsl: 'step(a, b)',
})
