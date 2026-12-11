import type { NodeDefinition } from '../../../GraphTypes'
import { bitMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const typedValueNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.value',
  label: '类型常量',
  en: 'value: gen<N, T>',
  name: 'value',
  group: bitMathGroup,
  libraryName: 'value',
  libraryGroup: '构造与转换',
  description: '输出任意标量或向量常量，可在属性面板切换目标维度 N 与元素类型 T。',
  types: ['<N extends GenDim, T>(a: gen<N, T>): gen<N, T>'],
  overloadable: true,
  signatureSelectable: true,
  // 保留 int 为首签名以兼容旧版 valueI32 存档迁移
  preferredFirst: 'int',
  search: [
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
  wgsl: 'a',
})
