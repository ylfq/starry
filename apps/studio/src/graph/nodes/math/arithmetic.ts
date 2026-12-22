/**
 * 算术运算节点（加减乘除、取余、乘加 FMA、绝对值、符号与取反）。
 */

import { unit, type Width } from '../../../math'
import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes, SHORTCUT_MATH_COLOR } from './TypedMathNodeFactory'

/** 算术与符号类数学节点列表（加减乘除、取余、取反、绝对值、符号与乘加）。 */
export const arithmeticNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'add',
    label: '加法',
    en: 'Add',
    name: '+',
    color: SHORTCUT_MATH_COLOR,
    icon: 'add',
    description: '将 A 与 B 相加，支持标量、向量、标量-向量混算与矩阵相加。',
    nativeScalarInputs: 'binary',
    search: ['算术', '矩阵相加', 'add', '+'],
    types: [
      '<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>',
      '<N>(a: mat<N>, b: mat<N>): mat<N>',
    ],
    params: { a: { f32: 0.5 }, b: { f32: 0.5 } },
  },
  {
    kind: 'subtract',
    label: '减法',
    en: 'Subtract',
    name: '-',
    color: SHORTCUT_MATH_COLOR,
    icon: 'subtract',
    description: '计算 A 减去 B，支持标量、向量、标量-向量混算与矩阵相减。',
    nativeScalarInputs: 'binary',
    search: ['算术', '矩阵相减', 'subtract', '−', '-'],
    types: [
      '<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>',
      '<N>(a: mat<N>, b: mat<N>): mat<N>',
    ],
    params: { a: { f32: 1 }, b: { f32: 0.5 } },
  },
  {
    kind: 'product',
    label: '乘法',
    en: 'Multiply',
    name: '*',
    color: SHORTCUT_MATH_COLOR,
    icon: 'product',
    description: '将 A 与 B 相乘，支持标量、向量、标量-向量混算以及矩阵与向量/标量/矩阵乘法。',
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
  },
  {
    kind: 'divide',
    label: '除法',
    en: 'Divide',
    name: '/',
    color: SHORTCUT_MATH_COLOR,
    icon: 'divide',
    description: '计算 A 除以 B。浮点除数为零时输出零。',
    nativeScalarInputs: 'binary',
    search: ['算术', 'divide', '÷', '/'],
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.remainder',
    label: '取余',
    name: '%',
    nativeScalarInputs: 'binary',
    search: ['算术', '浮点余数', '余数', 'remainder', '%'],
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
    params: { a: { f32: 0.5 }, b: { f32: 2 } },
  },
  {
    kind: 'wgsl.negate',
    label: '取负',
    name: '-',
    en: 'negate',
    libraryName: 'negate',
    search: ['算术', '取负', 'negate', '-'],
    types: ['<N extends GenDim, T extends Signed>(a: gen<N, T>): gen<N, T>'],
    params: { a: { f32: 0.5 } },
  },
  {
    kind: 'abs',
    label: '绝对值',
    en: 'Absolute',
    name: 'abs',
    color: SHORTCUT_MATH_COLOR,
    icon: 'abs',
    description: '取输入的绝对值。',
    types: ['<N extends GenDim, T extends Num>(a: gen<N, T>): gen<N, T>'],
    params: { a: { f32: -1 } },
  },
  {
    kind: 'wgsl.sign',
    label: '符号',
    name: 'sign',
    types: ['<N extends GenDim, T extends Signed>(a: gen<N, T>): gen<N, T>'],
    params: { a: { f32: -0.5 } },
  },
  {
    kind: 'wgsl.fma',
    label: '乘加',
    name: 'fma',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
    params: {
      a: { label: '乘数 A', default: 0.5 },
      b: { label: '乘数 B', default: 2 },
      c: { label: '加数', default: 0.25 },
    },
    wgsl: 'fma(a, b, c)',
  },
])
