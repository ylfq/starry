import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const smoothstepNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.smoothstep',
  label: '平滑阶跃',
  name: 'smoothstep',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
  params: {
    a: { label: '下边界', default: 0 },
    b: { label: '上边界', default: 1 },
    c: { label: '采样值', default: 0.5 },
  },
  wgsl: 'smoothstep(a, b, c)',
})
