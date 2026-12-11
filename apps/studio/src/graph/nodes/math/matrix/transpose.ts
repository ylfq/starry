import type { NodeDefinition } from '../../../GraphTypes'
import { matrixMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const matrixTransposeNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.transpose',
  label: '矩阵转置',
  name: 'transpose',
  group: matrixMathGroup,
  types: ['<N>(a: mat<N>): mat<N>'],
  wgsl: 'transpose(a)',
})
