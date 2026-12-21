import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const radiansNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.radians',
  label: '转为弧度',
  name: 'radians',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 30 } },
  wgsl: 'radians(a)',
})
