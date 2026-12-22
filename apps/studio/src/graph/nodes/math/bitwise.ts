/**
 * 整数位运算、位计数与 4×8 整数点积节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 整数按位与位操作节点列表（与/或/异或/取反、移位、位统计、位提取插入与反转）。 */
export const bitwiseNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.bitAnd',
    label: '按位与',
    name: '&',
    search: ['整数与位运算', '比较与逻辑', '按位与', '非短路与', '&'],
    types: ['<N extends GenDim, T extends Int | bool>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.bitOr',
    label: '按位或',
    name: '|',
    search: ['整数与位运算', '比较与逻辑', '按位或', '非短路或', '|'],
    types: ['<N extends GenDim, T extends Int | bool>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.bitXor',
    label: '按位异或',
    name: '^',
    types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.bitNot',
    label: '按位取反',
    name: '~',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.shiftLeft',
    label: '左移',
    name: '<<',
    types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: u32 | gen<N, u32>): gen<N, T>'],
    params: { b: { label: '位移', default: 3 } },
  },
  {
    kind: 'wgsl.shiftRight',
    label: '右移',
    name: '>>',
    types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: u32 | gen<N, u32>): gen<N, T>'],
    params: { b: { label: '位移', default: 3 } },
  },
  {
    kind: 'wgsl.countLeadingZeros',
    label: '前导零计数',
    name: 'countLeadingZeros',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.countTrailingZeros',
    label: '尾随零计数',
    name: 'countTrailingZeros',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.countOneBits',
    label: '置位数',
    name: 'countOneBits',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
  },
  {
    kind: 'wgsl.firstLeadingBit',
    label: '最高有效位',
    name: 'firstLeadingBit',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
    wgsl: 'firstLeadingBit(a)',
  },
  {
    kind: 'wgsl.firstTrailingBit',
    label: '最低有效位',
    name: 'firstTrailingBit',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
    wgsl: 'firstTrailingBit(a)',
  },
  {
    kind: 'wgsl.reverseBits',
    label: '位序反转',
    name: 'reverseBits',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, T>'],
    wgsl: 'reverseBits(a)',
  },
  {
    kind: 'wgsl.extractBits',
    label: '提取位段',
    name: 'extractBits',
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>, b: u32, c: u32): gen<N, T>'],
    params: { b: { label: '偏移', default: 2 }, c: { label: '位数', default: 4 } },
    wgsl: ({ outWgsl }) => `select(extractBits(a, min(b, 31u), min(c, 32u - min(b, 32u))), ${outWgsl}(0), b >= 32u || c == 0u)`,
  },
  {
    kind: 'wgsl.insertBits',
    label: '替换位段',
    name: 'insertBits',
    types: ['<N extends GenDim, T extends Int>(a: T | gen<N, T>, b: T | gen<N, T>, c: u32, d: u32): gen<N, T>'],
    params: { c: { label: '偏移', default: 2 }, d: { label: '位数', default: 4 } },
    wgsl: 'insertBits(a, b, min(c, 32u), min(d, 32u - min(c, 32u)))',
  },
  {
    kind: 'wgsl.dot4U8Packed',
    label: '四通道点积 · u8',
    name: 'dot4U8Packed',
    types: ['(a: u32, b: u32): u32'],
    params: { a: { default: 0x01020304 }, b: { default: 0x02030405 } },
  },
  {
    kind: 'wgsl.dot4I8Packed',
    label: '四通道点积 · i8',
    name: 'dot4I8Packed',
    types: ['(a: u32, b: u32): i32'],
    params: { a: { default: 0x01020304 }, b: { default: 0x02030405 } },
  },
])
