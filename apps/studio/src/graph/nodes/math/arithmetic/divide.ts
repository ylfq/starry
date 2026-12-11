import { laneCount, type MathType } from '../../../../math'
import type { NodeDefinition } from '../../../GraphTypes'
import { shortcutMathColor, shortcutMathGroup } from '../MathNodeConstants'
import { defineTypedMathNode } from '../TypedMathNodeFactory'

function safeFloatDivide(inputTypes: readonly MathType[], outWgsl: string) {
  const aIsScalar = laneCount(inputTypes[0]!) === 1
  const bIsScalar = laneCount(inputTypes[1]!) === 1
  const zeroB = bIsScalar ? '0.0' : `${outWgsl}(0.0)`
  const oneB = bIsScalar ? '1.0' : `${outWgsl}(1.0)`
  const zeroOut = aIsScalar && bIsScalar ? '0.0' : `${outWgsl}(0.0)`
  return {
    wgsl: `let isZero = b == ${zeroB}; let safe = select(b, ${oneB}, isZero); return select(a / safe, ${zeroOut}, isZero);`,
    wgslBody: true,
  }
}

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
  wgsl: ({ scalar, inputTypes, outWgsl }) => (scalar === 'scalar' ? safeFloatDivide(inputTypes, outWgsl) : '(a / b)'),
})
