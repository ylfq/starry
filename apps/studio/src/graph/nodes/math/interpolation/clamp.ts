import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const clampNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.clamp',
  label: '范围限制',
  name: 'clamp',
  group: scalarMathGroup,
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>, c: T | gen<N, T>): gen<N, T>'],
  params: {
    a: { label: '输入值', f32: 0.5 },
    b: { label: '下限', f32: 0, i32: 0, u32: 0 },
    c: { label: '上限', f32: 1, i32: 8, u32: 8 },
  },
  wgsl: 'clamp(a, b, c)',
})
