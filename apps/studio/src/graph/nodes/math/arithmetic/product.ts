import { unit, type Width } from '../../../../math'
import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const productNode: NodeDefinition = defineTypedMathNode({
  kind: 'product',
  label: '乘法',
  en: 'Multiply',
  name: '*',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'product',
  formula: 'A × B',
  description: '将 A 与 B 相乘，支持标量、向量、标量-向量混算以及矩阵与向量/标量/矩阵乘法。',
  quickSearch: false,
  nativeScalarInputs: 'binary',
  search: ['算术', '矩阵运算', '矩阵缩放', '标量乘矩阵', '矩阵乘向量', '向量乘矩阵', '矩阵乘积', 'product', 'multiply', '×', '*'],
  types: [
    '<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>',
    '<N>(a: mat<N>, b: f32): mat<N>',
    '<N>(a: f32, b: mat<N>): mat<N>',
    '<N>(a: mat<N>, b: vec<N, f32>): vec<N, f32>',
    '<N>(a: vec<N, f32>, b: mat<N>): vec<N, f32>',
    '<N>(a: mat<N>, b: mat<N>): mat<N>',
  ],
  portMeta: ({ clauseIndex, key, width }) => {
    if ((clauseIndex === 3 && key === 'b') || (clauseIndex === 4 && key === 'a')) {
      return { default: unit(width as Width) }
    }
    return undefined
  },
  wgsl: '(a * b)',
})
