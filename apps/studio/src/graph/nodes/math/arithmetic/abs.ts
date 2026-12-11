import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const absNode: NodeDefinition = defineTypedMathNode({
  kind: 'abs',
  label: '绝对值',
  en: 'Absolute',
  name: 'abs',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'abs',
  formula: '|A|',
  description: '取输入的绝对值。',
  quickSearch: false,
  types: ['<N extends GenDim, T extends Num>(a: gen<N, T>): gen<N, T>'],
  params: { a: { f32: -1 } },
  wgsl: 'abs(a)',
})
