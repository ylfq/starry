/**
 * 指数、对数、幂与平方根运算节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 指数、对数、幂次与平方根运算节点列表。 */
export const exponentialNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.exp',
    label: '自然指数',
    name: 'exp',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.exp2',
    label: '二进制指数',
    name: 'exp2',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.log',
    label: '自然对数',
    name: 'log',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.log2',
    label: '二进制对数',
    name: 'log2',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.pow',
    label: '幂',
    name: 'pow',
    types: ['<N extends GenDim>(a: f32 | gen<N, f32>, b: f32 | gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 }, b: { default: 2 } },
  },
  {
    kind: 'wgsl.sqrt',
    label: '平方根',
    name: 'sqrt',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.inverseSqrt',
    label: '平方根倒数',
    name: 'inverseSqrt',
    types: ['<N extends GenDim>(a: gen<N, f32>): gen<N, f32>'],
    params: { a: { default: 0.5 } },
  },
])
