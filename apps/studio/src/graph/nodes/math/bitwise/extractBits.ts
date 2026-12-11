import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const extractBitsNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.extractBits',
  label: '提取位段',
  name: 'extractBits',
  group: bitMathGroup,
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>, b: u32, c: u32): gen<N, T>'],
  params: { b: { label: '偏移', default: 2 }, c: { label: '位数', default: 4 } },
  wgsl: ({ outWgsl }) => `select(extractBits(a, min(b, 31u), min(c, 32u - min(b, 32u))), ${outWgsl}(0), b >= 32u || c == 0u)`,
})
