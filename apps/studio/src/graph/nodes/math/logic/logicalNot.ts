import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const logicalNotNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.logicalNot',
  label: '逻辑非',
  name: '!',
  group: logicMathGroup,
  types: ['<N extends GenDim>(a: gen<N, bool>): gen<N, bool>'],
  params: { a: { default: 1 } },
  wgsl: '(!a)',
})
