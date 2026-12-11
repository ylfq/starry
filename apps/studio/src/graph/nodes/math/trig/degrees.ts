import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const degreesNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.degrees',
  label: '转为角度',
  name: 'degrees',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'degrees(a)',
})
