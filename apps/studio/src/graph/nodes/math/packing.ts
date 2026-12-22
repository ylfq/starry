/**
 * WGSL 浮点与 4×8 整数打包/解包节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** WGSL 压缩像素/半精度打包与解包（`pack*`/`unpack*`）节点列表。 */
export const packingNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.pack2x16unorm',
    label: '打包归一化向量',
    name: 'pack2x16unorm',
    types: ['(a: vec<2, f32>): u32'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.unpack2x16unorm',
    label: '解包归一化向量',
    name: 'unpack2x16unorm',
    types: ['(a: u32): vec<2, f32>'],
    params: { a: { default: 0 } },
  },
  {
    kind: 'wgsl.pack2x16snorm',
    label: '打包归一化向量',
    name: 'pack2x16snorm',
    types: ['(a: vec<2, f32>): u32'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.unpack2x16snorm',
    label: '解包归一化向量',
    name: 'unpack2x16snorm',
    types: ['(a: u32): vec<2, f32>'],
    params: { a: { default: 0 } },
  },
  {
    kind: 'wgsl.pack4x8unorm',
    label: '打包归一化向量',
    name: 'pack4x8unorm',
    types: ['(a: vec<4, f32>): u32'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.unpack4x8unorm',
    label: '解包归一化向量',
    name: 'unpack4x8unorm',
    types: ['(a: u32): vec<4, f32>'],
    params: { a: { default: 0 } },
  },
  {
    kind: 'wgsl.pack4x8snorm',
    label: '打包归一化向量',
    name: 'pack4x8snorm',
    types: ['(a: vec<4, f32>): u32'],
    params: { a: { default: 0.5 } },
  },
  {
    kind: 'wgsl.unpack4x8snorm',
    label: '解包归一化向量',
    name: 'unpack4x8snorm',
    types: ['(a: u32): vec<4, f32>'],
    params: { a: { default: 0 } },
  },
  {
    kind: 'wgsl.pack4xU8',
    label: '打包整数',
    name: 'pack4xU8',
    types: ['(a: vec<4, u32>): u32'],
    params: { a: { default: [1, 2, 3, 4] } },
  },
  {
    kind: 'wgsl.pack4xU8Clamp',
    label: '限幅打包整数',
    name: 'pack4xU8Clamp',
    types: ['(a: vec<4, u32>): u32'],
    params: { a: { default: [1, 2, 3, 4] } },
  },
  {
    kind: 'wgsl.unpack4xU8',
    label: '解包整数',
    name: 'unpack4xU8',
    types: ['(a: u32): vec<4, u32>'],
    params: { a: { default: 0x04030201 } },
  },
  {
    kind: 'wgsl.pack4xI8',
    label: '打包整数',
    name: 'pack4xI8',
    types: ['(a: vec<4, i32>): u32'],
    params: { a: { default: [1, 2, 3, 4] } },
  },
  {
    kind: 'wgsl.pack4xI8Clamp',
    label: '限幅打包整数',
    name: 'pack4xI8Clamp',
    types: ['(a: vec<4, i32>): u32'],
    params: { a: { default: [1, 2, 3, 4] } },
  },
  {
    kind: 'wgsl.unpack4xI8',
    label: '解包整数',
    name: 'unpack4xI8',
    types: ['(a: u32): vec<4, i32>'],
    params: { a: { default: 0x04030201 } },
  },
  {
    kind: 'wgsl.pack2x16float',
    label: '打包半精度浮点数',
    name: 'pack2x16float',
    types: ['(a: vec<2, f32>): u32'],
    params: { a: { default: [1, 0.5] } },
  },
  {
    kind: 'wgsl.unpack2x16float',
    label: '解包半精度浮点数',
    name: 'unpack2x16float',
    types: ['(a: u32): vec<2, f32>'],
    params: { a: { default: 0x38003c00 } },
  },
])
