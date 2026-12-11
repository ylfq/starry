import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitcastU32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitcastU32',
  label: '位重解释 · u32',
  en: 'bitcast<u32>',
  name: 'bitcast<u32>',
  group: bitMathGroup,
  libraryName: 'bitcast<u32>',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '位重解释', 'bitcast', 'u32'],
  types: ['<N extends GenDim, T extends f32 | i32>(a: gen<N, T>): gen<N, u32>'],
  params: { a: { f32: 1, i32: 1065353216 } },
  wgsl: ({ outWgsl }) => `bitcast<${outWgsl}>(a)`,
})
