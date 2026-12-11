import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const castBoolNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.castBool',
  label: '类型转换 · bool',
  en: 'bool(x)',
  name: 'bool',
  group: bitMathGroup,
  libraryName: 'bool',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '类型转换', 'cast', '转为 bool', 'bool'],
  types: ['<N extends GenDim, T extends Num>(a: gen<N, T>): gen<N, bool>'],
  params: { a: { default: 1 } },
  wgsl: ({ outWgsl }) => `${outWgsl}(a)`,
})
