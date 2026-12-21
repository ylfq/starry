import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const subtractNode: NodeDefinition = defineTypedMathNode({
  kind: 'subtract',
  label: '减法',
  en: 'Subtract',
  name: '-',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'subtract',
  formula: 'A − B',
  description: '计算 A 减去 B，支持标量、向量、标量-向量混算与矩阵相减。',
  quickSearch: false,
  nativeScalarInputs: 'binary',
  search: ['算术', '矩阵相减', 'subtract', '−', '-'],
  types: [
    '<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>',
    '<N>(a: mat<N>, b: mat<N>): mat<N>',
  ],
  params: { a: { f32: 1 }, b: { f32: 0.5 } },
  wgsl: '(a - b)',
})
