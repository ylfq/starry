import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

export const divideNode: NodeDefinition = defineTypedMathNode({
  kind: 'divide',
  label: '除法',
  en: 'Divide',
  name: '/',
  group: shortcutMathGroup,
  color: shortcutMathColor,
  icon: 'divide',
  formula: 'A ÷ B',
  description: '计算 A 除以 B。浮点除数为零时输出零。',
  quickSearch: false,
  nativeScalarInputs: 'binary',
  search: ['算术', 'divide', '÷', '/'],
  types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
})
