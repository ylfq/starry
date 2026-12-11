import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitcastI32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitcastI32',
  label: '位重解释 · i32',
  en: 'bitcast<i32>',
  name: 'bitcast<i32>',
  group: bitMathGroup,
  libraryName: 'bitcast<i32>',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '位重解释', 'bitcast', 'i32'],
  types: ['<N extends GenDim, T extends f32 | u32>(a: gen<N, T>): gen<N, i32>'],
  params: { a: { f32: 1, u32: 1065353216 } },
  wgsl: ({ outWgsl }) => `bitcast<${outWgsl}>(a)`,
})
