import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const splatNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.splat',
  label: '广播标量',
  en: 'splat: vec<N, T>',
  name: 'splat',
  group: vectorMathGroup,
  libraryName: 'splat',
  libraryGroup: '构造与转换',
  description: '将标量 T 复制广播到目标向量 vec<N, T> 的全部分量，连线时内部自动推断具体类型。',
  types: ['<N, T>(a: T): vec<N, T>'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  search: ['构造与转换', '广播', 'vecN', 'vec<N, T>', 'vec2', 'vec3', 'vec4', 'ivec2', 'uvec2', 'bvec2', 'f32', 'i32', 'u32', 'bool'],
  params: { a: { default: 1 } },
  wgsl: ({ outWgsl }) => `${outWgsl}(a)`,
})
