import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const selectNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.select',
  label: '条件选择',
  name: 'select',
  group: logicMathGroup,
  nativeScalarInputs: [2],
  types: ['<N extends GenDim, T>(a: T | gen<N, T>, b: T | gen<N, T>, c: bool | gen<N, bool>): gen<N, T>'],
  params: {
    a: { f32: 0, bool: 1 },
    b: { f32: 1, bool: 0 },
    c: { label: '条件', default: 1 },
  },
  wgsl: 'select(a, b, c)',
})
