import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const shiftRightNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.shiftRight',
  label: '右移',
  name: '>>',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: u32 | gen<N, u32>): gen<N, T>'],
  params: { b: { label: '位移', default: 3 } },
})
