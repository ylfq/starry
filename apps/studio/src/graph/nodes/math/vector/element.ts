import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const elementNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.element',
  label: '提取分量',
  en: 'vec<N, T>[i]',
  name: 'Index',
  group: vectorMathGroup,
  description: '按整数索引提取任意向量 vec<N, T> 的单个分量，连线时内部自动推断具体类型。',
  search: ['向量与几何', 'vecN', 'vec<N, T>', 'index', 'element', '索引', '下标'],
  types: ['<N, T>(a: vec<N, T>, b: i32): T'],
  params: { a: { default: 'unit' }, b: { label: '分量索引', default: 0 } },
  wgsl: ({ width }) => `a[clamp(b, 0, ${width - 1})]`,
})
