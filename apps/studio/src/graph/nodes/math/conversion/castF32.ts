import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const castF32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.castF32',
  label: '类型转换 · f32',
  en: 'f32(x)',
  name: 'f32',
  group: bitMathGroup,
  libraryName: 'f32',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '类型转换', 'cast', '转为 f32', 'f32'],
  types: ['<N extends GenDim, T extends i32 | u32 | bool>(a: gen<N, T>): gen<N, f32>'],
  params: { a: { default: 1 } },
  wgsl: ({ outWgsl }) => `${outWgsl}(a)`,
})
