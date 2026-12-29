/** 「常量（Constant）」全 WGSL 标量/向量多态常量节点定义（默认 f32 标量）。 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNode } from '../math/TypedMathNodeFactory'

/** 支持默认 f32 标量以及任意 2~4 维浮点/整数/布尔向量切换的多态常量节点。 */
export const typedValueNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.value',
  label: '常量',
  en: 'Constant',
  name: 'value',
  libraryName: 'value',
  color: '#8db5a6',
  icon: 'value',
  description: '输出任意标量或向量常量（默认 f32 标量），可在属性面板切换目标维度 N 与元素类型 T。',
  types: ['<N extends GenDim, T>(a: gen<N, T>): gen<N, T>'],
  overloadable: true,
  signatureSelectable: true,
  preferredFirst: 'scalar',
  params: {
    a: { f32: 0.5, i32: 1, u32: 1, bool: 1, label: '数值', description: '输出的常数值' },
  },
  search: [
    '数值',
    '常量',
    '浮点',
    'float',
    'scalar',
    'constant',
    '构造与转换',
    'vecN',
    'vec<N, T>',
    'f32',
    'i32',
    'u32',
    'bool',
    'vec2',
    'vec3',
    'vec4',
    'ivec2',
    'ivec3',
    'ivec4',
    'uvec2',
    'uvec3',
    'uvec4',
    'bvec2',
    'bvec3',
    'bvec4',
    '整数',
    '布尔值',
    '向量常量',
  ],
})
