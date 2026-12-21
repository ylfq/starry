import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const refractNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.refract',
  label: '折射方向',
  en: 'refract(vec<N, f32>)',
  name: 'refract',
  group: vectorMathGroup,
  description: '按表面法线与折射率比计算入射向量的折射方向，连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'refract', '折射'],
  types: ['<N>(a: vec<N, f32>, b: vec<N, f32>, c: f32): vec<N, f32>'],
  params: {
    a: { default: 'unit' },
    b: { default: 'unit1' },
    c: { label: '折射率比', default: 0.75 },
  },
  wgsl: 'refract(a, b, c)',
})
