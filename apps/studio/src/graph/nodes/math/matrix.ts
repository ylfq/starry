/**
 * 矩阵转置、行列式与按列提取节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 方阵运算节点列表（提取列、行列式与转置）。 */
export const matrixNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.column',
    label: '提取矩阵列',
    name: 'Column',
    types: ['<N>(a: mat<N>, b: i32): vec<N, f32>'],
    params: { b: { label: '列索引', default: 0 } },
  },
  {
    kind: 'wgsl.transpose',
    label: '矩阵转置',
    name: 'transpose',
    types: ['<N>(a: mat<N>): mat<N>'],
  },
  {
    kind: 'wgsl.determinant',
    label: '行列式',
    name: 'determinant',
    types: ['<N>(a: mat<N>): f32'],
  },
])
