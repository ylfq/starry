import type { NodeDefinition } from '../../../GraphTypes'
import { matrixMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const matrixColumnNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.column',
  label: '提取矩阵列',
  name: 'Column',
  group: matrixMathGroup,
  types: ['<N>(a: mat<N>, b: i32): vec<N, f32>'],
  params: { b: { label: '列索引', default: 0 } },
  wgsl: ({ width }) => `a[clamp(b, 0, ${width - 1})]`,
})
