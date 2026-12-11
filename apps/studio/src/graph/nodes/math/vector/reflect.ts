import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const reflectNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.reflect',
  label: '反射方向',
  en: 'reflect(vec<N, f32>)',
  name: 'reflect',
  group: vectorMathGroup,
  description: '按表面法线计算入射向量的反射方向，连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'reflect', '反射'],
  types: ['<N>(a: vec<N, f32>, b: vec<N, f32>): vec<N, f32>'],
  params: { a: { default: 'unit' }, b: { default: 'unit1' } },
  wgsl: 'reflect(a, b)',
})
