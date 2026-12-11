import type { NodeDefinition } from '../../../GraphTypes'
import { logicMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const anyNode: NodeDefinition = defineTypedMathNode({
  kind: 'wgsl.any',
  label: '任意分量为真',
  en: 'any(gen<N, bool>)',
  name: 'any',
  group: logicMathGroup,
  description: '判断布尔值或布尔向量是否存在真值分量，连线时内部自动推断维度。',
  search: ['比较与逻辑', 'vecN', 'vec<N, bool>', 'any', '任一为真'],
  types: ['<N extends GenDim>(a: gen<N, bool>): bool'],
  params: { a: { default: 'unit' } },
  wgsl: 'any(a)',
})
