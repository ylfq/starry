import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const cosNode: NodeDefinition = defineTypedMathNode({
  kind: 'cos',
  label: '余弦',
  en: 'Cosine',
  name: 'cos',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'cos',
  formula: 'cos(A)',
  description: '计算输入的余弦。角度单位为弧度。',
  quickSearch: false,
  types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  wgsl: 'cos(a)',
})
