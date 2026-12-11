import type { NodeDefinition } from '../../../GraphTypes'
import { vectorMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const distanceNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.distance',
  label: '两点距离',
  en: 'distance(gen<N, f32>)',
  name: 'distance',
  group: vectorMathGroup,
  description: '计算两点之间的欧氏距离，连线时内部自动推断维度。',
  search: ['向量与几何', 'vecN', 'vec<N, f32>', 'distance', '距离'],
  types: ['<N extends GenDim>(a: gen<N, f32>, b: gen<N, f32>): f32'],
  params: {
    a: { default: ({ width }) => (width === 1 ? 0.5 : [1, ...Array<number>(width - 1).fill(0)]) },
    b: { default: 'unit1' },
  },
  wgsl: 'distance(a, b)',
})
