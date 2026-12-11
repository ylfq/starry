import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const allNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.all',
  label: '全部分量为真',
  en: 'all(gen<N, bool>)',
  name: 'all',
  group: logicMathGroup,
  description: '判断布尔值或布尔向量是否全部分量为真，连线时内部自动推断维度。',
  search: ['比较与逻辑', 'vecN', 'vec<N, bool>', 'all', '全真'],
  types: ['<N extends GenDim>(a: gen<N, bool>): bool'],
  params: { a: { default: 'unit' } },
  wgsl: 'all(a)',
})
