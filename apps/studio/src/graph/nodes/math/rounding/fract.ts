import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const fractNode: NodeDefinition = defineTypedMathNode({
  kind: 'fract',
  label: '小数部分',
  en: 'Fraction',
  name: 'fract',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'fract',
  formula: 'fract(A)',
  description: '输出 A − floor(A)，结果在 0 到 1 之间，不含 1。',
  quickSearch: false,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  params: { a: { default: 0.25 } },
  wgsl: 'fract(a)',
})
