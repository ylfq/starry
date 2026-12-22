/**
 * 三角、反三角、双曲与角度弧度换算节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes, SHORTCUT_MATH_COLOR } from './TypedMathNodeFactory'

/** 三角、反三角、双曲、反双曲与弧度角度互转节点列表。 */
export const trigNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'sin',
    label: '正弦',
    en: 'Sine',
    name: 'sin',
    color: SHORTCUT_MATH_COLOR,
    icon: 'sin',
    description: '计算输入的正弦。角度单位为弧度。',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  },
  {
    kind: 'cos',
    label: '余弦',
    en: 'Cosine',
    name: 'cos',
    color: SHORTCUT_MATH_COLOR,
    icon: 'cos',
    description: '计算输入的余弦。角度单位为弧度。',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
  },
  {
    kind: 'wgsl.tan',
    label: '正切',
    name: 'tan',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.asin',
    label: '反正弦',
    name: 'asin',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.acos',
    label: '反余弦',
    name: 'acos',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.atan',
    label: '反正切',
    name: 'atan',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.atan2',
    label: '双参数反正切',
    name: 'atan2',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 }, b: { default: 2 } },
  },
  {
    kind: 'wgsl.sinh',
    label: '双曲正弦',
    name: 'sinh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.cosh',
    label: '双曲余弦',
    name: 'cosh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.tanh',
    label: '双曲正切',
    name: 'tanh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.asinh',
    label: '反双曲正弦',
    name: 'asinh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.acosh',
    label: '反双曲余弦',
    name: 'acosh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 1.5 } },
  },
  {
    kind: 'wgsl.atanh',
    label: '反双曲正切',
    name: 'atanh',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.degrees',
    label: '转为角度',
    name: 'degrees',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.radians',
    label: '转为弧度',
    name: 'radians',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 30 } },
  },
])
