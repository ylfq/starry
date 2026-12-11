import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const signNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.sign',
  label: '符号',
  name: 'sign',
  group: scalarMathGroup,
  types: ['<N extends GenDim, T extends Signed>(a: gen<N, T>): gen<N, T>'],
  params: { a: { f32: -0.5 } },
  wgsl: 'sign(a)',
})
