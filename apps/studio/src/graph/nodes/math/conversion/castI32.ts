import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const castI32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.castI32',
  label: '类型转换 · i32',
  en: 'i32(x)',
  name: 'i32',
  group: bitMathGroup,
  libraryName: 'i32',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '类型转换', 'cast', '转为 i32', 'i32'],
  types: ['<N extends GenDim, T extends f32 | u32 | bool>(a: gen<N, T>): gen<N, i32>'],
  params: { a: { default: 1 } },
  wgsl: ({ outWgsl }) => `${outWgsl}(a)`,
})
