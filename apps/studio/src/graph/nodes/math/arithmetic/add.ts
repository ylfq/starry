import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const addNode: NodeDefinition = defineTypedMathNode({
  kind: 'add',
  label: '加法',
  en: 'Add',
  name: '+',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'add',
  formula: 'A + B',
  description: '将 A 与 B 相加，支持标量、向量、标量-向量混算与矩阵相加。',
  quickSearch: false,
  nativeScalarInputs: 'binary',
  search: ['算术', '矩阵相加', 'add', '+'],
  types: [
    '<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>',
    '<N>(a: mat<N>, b: mat<N>): mat<N>',
  ],
  params: { a: { f32: 0.5 }, b: { f32: 0.5 } },
  wgsl: '(a + b)',
})
