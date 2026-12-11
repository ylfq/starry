import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const acoshNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.acosh',
  label: '反双曲余弦',
  name: 'acosh',
  group: scalarMathGroup,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 1.5 } },
  wgsl: 'acosh(a)',
})
