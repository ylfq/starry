import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const logicalOrNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.logicalOr',
  label: '逻辑或',
  name: '||',
  group: logicMathGroup,
  types: ['(a: bool, b: bool): bool'],
  params: { a: { default: 1 }, b: { default: 0 } },
  wgsl: '(a || b)',
})
