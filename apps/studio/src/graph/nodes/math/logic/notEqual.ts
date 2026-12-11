import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const notEqualNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.notEqual',
  label: '不等于',
  name: '!=',
  group: logicMathGroup,
  types: ['<N extends GenDim, T>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
  params: { a: { f32: 0.25, bool: 1 }, b: { f32: 0.5, bool: 0 } },
  wgsl: '(a != b)',
})
