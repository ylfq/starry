/**
 * 区间钳制、最值、插值、阶跃与平滑阶跃节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes, SHORTCUT_MATH_COLOR } from './TypedMathNodeFactory'

/** 极值、钳制、线性插值、阶跃、平滑阶跃与饱和运算节点列表。 */
export const interpolationNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'min',
    label: '最小值',
    en: 'Minimum',
    name: 'min',
    color: SHORTCUT_MATH_COLOR,
    icon: 'min',
    description: '取 A 和 B 中较小的值。',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.75 } },
  },
  {
    kind: 'max',
    label: '最大值',
    en: 'Maximum',
    name: 'max',
    color: SHORTCUT_MATH_COLOR,
    icon: 'max',
    description: '取 A 和 B 中较大的值。',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.75 } },
  },
  {
    kind: 'wgsl.clamp',
    label: '范围限制',
    name: 'clamp',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>, c: T | gen<N, T>): gen<N, T>'],
    params: {
      a: { label: '输入值', f32: 0.5 },
      b: { label: '下限', f32: 0, i32: 0, u32: 0 },
      c: { label: '上限', f32: 1, i32: 8, u32: 8 },
    },
  },
  {
    kind: 'wgsl.mix',
    label: '线性插值',
    name: 'mix',
    nativeScalarInputs: [2],
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
    params: {
      a: { label: '起点', default: 0 },
      b: { label: '终点', default: 1 },
      c: { label: '权重', default: 0.5 },
    },
  },
  {
    kind: 'wgsl.saturate',
    label: '饱和限制',
    name: 'saturate',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 1.25 } },
  },
  {
    kind: 'wgsl.step',
    label: '阶跃',
    name: 'step',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
    params: {
      a: { label: '边界', default: 0.5 },
      b: { label: '采样值', default: 0.75 },
    },
  },
  {
    kind: 'wgsl.smoothstep',
    label: '平滑阶跃',
    name: 'smoothstep',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>, c: f32 | gen<N, f32>): gen<N, f32>'],
    params: {
      a: { label: '下边界', default: 0 },
      b: { label: '上边界', default: 1 },
      c: { label: '采样值', default: 0.5 },
    },
  },
])
