import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const crossNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.cross',
  label: '叉积',
  name: 'cross',
  group: vectorMathGroup,
  types: ['(a: vec<3, f32>, b: vec<3, f32>): vec<3, f32>'],
  params: { a: { default: [1, 0, 0] }, b: { default: [0, 1, 0] } },
  wgsl: 'cross(a, b)',
})
