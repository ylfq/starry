import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const minNode: NodeDefinition = defineTypedMathNode({
  kind: 'min',
  label: '最小值',
  en: 'Minimum',
  name: 'min',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'min',
  formula: 'min(A, B)',
  description: '取 A 和 B 中较小的值。',
  quickSearch: false,
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  params: { a: { f32: 0.25 }, b: { f32: 0.75 } },
  wgsl: 'min(a, b)',
})
