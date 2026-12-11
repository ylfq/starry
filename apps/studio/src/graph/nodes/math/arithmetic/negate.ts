import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const negateNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.negate',
  label: '取负',
  name: '-',
  en: 'negate',
  group: scalarMathGroup,
  libraryName: 'negate',
  search: ['算术', '取负', 'negate', '-'],
  types: ['<N extends GenDim, T extends Signed>(a: gen<N, T>): gen<N, T>'],
  params: { a: { f32: 0.5 } },
  wgsl: '(-a)',
})
