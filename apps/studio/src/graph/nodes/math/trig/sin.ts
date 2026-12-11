import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const sinNode: NodeDefinition = defineTypedMathNode({
  kind: 'sin',
  label: '正弦',
  en: 'Sine',
  name: 'sin',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'sin',
  formula: 'sin(A)',
  description: '计算输入的正弦。角度单位为弧度。',
  quickSearch: false,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  wgsl: 'sin(a)',
})
