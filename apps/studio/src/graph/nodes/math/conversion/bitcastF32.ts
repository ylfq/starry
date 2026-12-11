import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const bitcastF32Node: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.bitcastF32',
  label: '位重解释 · f32',
  en: 'bitcast<f32>',
  name: 'bitcast<f32>',
  group: bitMathGroup,
  libraryName: 'bitcast<f32>',
  libraryGroup: '构造与转换',
  search: ['构造与转换', '位重解释', 'bitcast', 'f32'],
  types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, f32>'],
  params: { a: { default: 1065353216 } },
  wgsl: ({ outWgsl }) => `bitcast<${outWgsl}>(a)`,
})
