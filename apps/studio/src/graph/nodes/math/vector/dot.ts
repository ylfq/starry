import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const dotNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.dot',
  label: '点积',
  en: 'dot(vec<N, Num>)',
  name: 'dot',
  group: vectorMathGroup,
  description: '计算两个同维数值向量的内积，连线时内部自动推断具体类型。',
  search: ['向量与几何', 'vecN', 'vec<N, T>', 'vec<N, Num>', 'dot', '点积', '内积'],
  types: ['<N, T extends Num>(a: vec<N, T>, b: vec<N, T>): T'],
  params: { a: { default: 'unit' }, b: { default: 'unit' } },
  wgsl: 'dot(a, b)',
})
