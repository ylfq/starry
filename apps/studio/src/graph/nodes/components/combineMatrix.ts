import { unit, type Width } from '../../../math'
import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNode } from '../math/TypedMathNodeFactory'

export const combineMatrixNode: NodeDefinition = defineTypedMathNode({
  kind: 'combineMatrix',
  label: '矩阵组合',
  en: 'Combine mat<N>',
  name: 'CombineMat',
  group: '组合与拆分',
  color: '#8bc8a5',
  icon: 'combine',
  types: ['<N>(...cols: Tuple<N, vec<N, f32>>): mat<N>'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  component: true,
  libraryName: 'CombineMat',
  libraryGroup: '组合与拆分',
  quickSearch: false,
  description: '按接入列向量维度自动适配，将列向量组合为方阵（...cols: Tuple<N, vec<N, f32>>: mat<N>）。',
  search: [
    'mat2 mat3 mat4 matN mat<N> vec2 vec3 vec4 vecN 矩阵运算 构造与转换',
    '矩阵 组合 构造 合并 拼接 按列构造矩阵 combine matrix compose mat',
  ],
  portMeta: ({ width, laneIndex = 0 }) => ({
    label: `列 ${laneIndex + 1}`,
    description: `输出方阵的第 ${laneIndex + 1} 列向量`,
    default: unit(width as Width, laneIndex),
  }),
  wgsl: ({ outWgsl, inputs }) => `${outWgsl}(${inputs.map(p => p.key).join(', ')})`,
})
