import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const fmaNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.fma',
  label: '乘加',
  name: 'fma',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
  params: {
    a: { label: '乘数 A', default: 0.5 },
    b: { label: '乘数 B', default: 2 },
    c: { label: '加数', default: 0.25 },
  },
  wgsl: 'fma(a, b, c)',
})
