import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const maxNode: NodeDefinition = defineTypedMathNode({
  kind: 'max',
  label: '最大值',
  en: 'Maximum',
  name: 'max',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'max',
  formula: 'max(A, B)',
  description: '取 A 和 B 中较大的值。',
  quickSearch: false,
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  params: { a: { f32: 0.25 }, b: { f32: 0.75 } },
  wgsl: 'max(a, b)',
})
