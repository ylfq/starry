import type { NodeDefinition } from '../../../GraphTypes'
import { scalarMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const remainderNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.remainder',
  label: '取余',
  name: '%',
  group: scalarMathGroup,
  nativeScalarInputs: 'binary',
  search: ['算术', '浮点余数', '余数', 'remainder', '%'],
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  params: { a: { f32: 0.5 }, b: { f32: 2 } },
  wgsl: '(a % b)',
})
