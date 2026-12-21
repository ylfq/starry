import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const insertBitsNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.insertBits',
  label: '替换位段',
  name: 'insertBits',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: T | gen<N, T>, c: u32, d: u32): gen<N, T>'],
  params: { c: { label: '偏移', default: 2 }, d: { label: '位数', default: 4 } },
  wgsl: 'insertBits(a, b, min(c, 32u), min(d, 32u - min(c, 32u)))',
})
