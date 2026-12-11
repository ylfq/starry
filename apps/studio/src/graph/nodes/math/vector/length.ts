import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const lengthNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.length',
  label: '长度',
  en: 'length(gen<N, f32>)',
  name: 'length',
  group: vectorMathGroup,
  description: '计算浮点标量或向量的欧氏长度，连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'length', '模长', '长度'],
  types: ['<N extends GenDim>(a: gen<N, f32>): f32'],
  params: { a: { default: 'unit' } },
  wgsl: 'length(a)',
})
