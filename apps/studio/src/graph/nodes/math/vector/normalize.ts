import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const normalizeNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.normalize',
  label: '归一化',
  en: 'normalize(vec<N, f32>)',
  name: 'normalize',
  group: vectorMathGroup,
  description: '将非零浮点向量缩放为单位长度（零向量保留为零），连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'normalize', '单位化'],
  types: ['<N>(a: vec<N, f32>): vec<N, f32>'],
  params: { a: { default: 'unit' } },
  wgsl: ({ outWgsl }) => ({ wgsl: `if (all(a == ${outWgsl}(0.0))) { return a; } return normalize(a);`, wgslBody: true }),
})
