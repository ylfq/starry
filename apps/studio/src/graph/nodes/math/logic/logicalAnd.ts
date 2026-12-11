import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const logicalAndNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.logicalAnd',
  label: '逻辑与',
  name: '&&',
  group: logicMathGroup,
  types: ['(a: bool, b: bool): bool'],
  params: { a: { default: 1 }, b: { default: 0 } },
  wgsl: '(a && b)',
})
