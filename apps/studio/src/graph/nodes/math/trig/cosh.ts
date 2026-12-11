import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const coshNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.cosh',
  label: '双曲余弦',
  name: 'cosh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.5 } },
  wgsl: 'cosh(a)',
})
