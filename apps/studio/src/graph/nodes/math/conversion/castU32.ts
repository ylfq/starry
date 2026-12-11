import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const castU32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.castU32',
  label: '类型转换 · u32',
  en: 'u32(x)',
  name: 'u32',
  group: bitMathGroup,
  libraryName: 'u32',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '类型转换', 'cast', '转为 u32', 'u32'],
  types: ['<N extends GenDim, T extends f32 | i32 | bool>(a: gen<N, T>): gen<N, u32>'],
  params: { a: { default: 1 } },
  wgsl: ({ outWgsl }) => `${outWgsl}(a)`,
})
