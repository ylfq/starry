/**
 * 取整、小数部分提取、浮点分解（frexp / modf / ldexp）与半精度量化节点。
 */

import { laneCount } from '../../../math'
import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes, SHORTCUT_MATH_COLOR, type TypedWgslTemplate } from './TypedMathNodeFactory'

/** 分段计算 2 的幂，避免中间值过早溢出；标量与向量均直接走原生 WGSL。 */
const nativeLdexp: TypedWgslTemplate = ({ inWgsl, outWgsl, outputType }) => {
  if (laneCount(outputType) === 1) {
    return {
      wgsl: 'let e = clamp(b, -300, 128); let first = clamp(e, -126, 127); return (a * exp2(f32(first))) * exp2(f32(e - first));',
      wgslBody: true,
    }
  }
  const bWgsl = inWgsl[1]!
  return {
    wgsl: `let e = clamp(b, ${bWgsl}(-300), ${bWgsl}(128)); let first = clamp(e, ${bWgsl}(-126), ${bWgsl}(127)); return (a * exp2(${outWgsl}(first))) * exp2(${outWgsl}(e - first));`,
    wgslBody: true,
  }
}

/** 取整、小数部分、浮点拆解（`frexp`/`modf`/`ldexp`）与半精度量化节点列表。 */
export const roundingNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.floor',
    label: '向下取整',
    name: 'floor',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.ceil',
    label: '向上取整',
    name: 'ceil',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.trunc',
    label: '向零取整',
    name: 'trunc',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 1.75 } },
  },
  {
    kind: 'wgsl.round',
    label: '就近取偶',
    name: 'round',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 2.5 } },
  },
  {
    kind: 'fract',
    label: '小数部分',
    en: 'Fraction',
    name: 'fract',
    color: SHORTCUT_MATH_COLOR,
    icon: 'fract',
    description: '输出 A − floor(A)，结果在 0 到 1 之间，不含 1。',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.25 } },
  },
  {
    kind: 'wgsl.ldexp',
    label: '按二次幂缩放',
    name: 'ldexp',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: i32 | gen<N, i32>): gen<N, f32>'],
    params: {
      a: { label: '尾数', default: 0.75 },
      b: { label: '指数', default: 3 },
    },
    wgsl: nativeLdexp,
  },
  {
    kind: 'wgsl.frexpFract',
    label: '浮点尾数',
    name: 'frexp · fract',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 6 } },
    wgsl: 'frexp(a).fract',
  },
  {
    kind: 'wgsl.frexpExp',
    label: '浮点指数',
    name: 'frexp · exp',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, i32>'],
    params: { a: { default: 6 } },
    wgsl: 'frexp(a).exp',
  },
  {
    kind: 'wgsl.modfFract',
    label: '带符号小数',
    name: 'modf · fract',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: -2.75 } },
    wgsl: 'modf(a).fract',
  },
  {
    kind: 'wgsl.modfWhole',
    label: '整数部分',
    name: 'modf · whole',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: -2.75 } },
    wgsl: 'modf(a).whole',
  },
  {
    kind: 'wgsl.quantizeToF16',
    label: '半精度量化',
    name: 'quantizeToF16',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.3333 } },
    wgsl: 'quantizeToF16(a)',
  },
])
