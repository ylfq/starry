import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const saturateNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.saturate',
  label: '饱和限制',
  name: 'saturate',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 1.25 } },
  wgsl: 'saturate(a)',
})
