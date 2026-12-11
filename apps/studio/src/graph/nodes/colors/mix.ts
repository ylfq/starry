import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

export const mixNode: NodeDefinition = defineNode({
  kind: 'mix',
  label: '颜色混合',
  en: 'Mix',
  group: '运算',
  color: '#b398c4',
  description: '按比例混合两种颜色。可用标量节点驱动混合系数。',
  types: ['(a: f32 | vec<3, f32>, b: f32 | vec<3, f32>, factor: f32): vec<3, f32>'],
  inputs: [
    { key: 'a', label: '颜色 A', type: 'color' },
    { key: 'b', label: '颜色 B', type: 'color' },
    { key: 'factor', label: '系数', type: 'scalar' },
  ],
  output: 'color',
  wrapOutput: true,
  params: [rangeParam('factor', '混合比例', 0.5, 0, 1, 0.01, { description: '从颜色 A 过渡到颜色 B 的混合权重（0 为 A，1 为 B）' })],
  compile({ ops: { n, vec, add, sub, mul }, inputs: { color, scalar } }) {
    const a = color('a', vec('color', n(0))),
      b = color('b', vec('color', n(1))),
      factor = scalar('factor')
    return add(a, mul(sub(b, a), factor))
  },
})
