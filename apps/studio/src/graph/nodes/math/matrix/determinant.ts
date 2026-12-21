import type { NodeDefinition } from '../../../GraphTypes'
import { matrixMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const matrixDeterminantNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.determinant',
  label: '行列式',
  name: 'determinant',
  group: matrixMathGroup,
  types: ['<N>(a: mat<N>): f32'],
  wgsl: 'determinant(a)',
})
