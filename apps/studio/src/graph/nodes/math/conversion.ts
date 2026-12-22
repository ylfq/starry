/**
 * 标量/向量类型转换、位模式重解释（bitcast）与标量广播（splat）节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 标量广播、显式类型转换与按位重解释（`bitcast`）节点列表。 */
export const conversionNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.splat',
    label: '广播标量',
    en: 'splat: vec<N, T>',
    name: 'splat',
    libraryName: 'splat',
    description: '将标量 T 复制广播到目标向量 vec<N, T> 的全部分量，连线时内部自动推断具体类型。',
    types: ['<N, T>(a: T): vec<N, T>'],
    idStyle: 'pivot',
    overloadable: true,
    signatureSelectable: true,
    search: ['构造与转换', '广播', 'vecN', 'vec<N, T>', 'vec2', 'vec3', 'vec4', 'ivec2', 'uvec2', 'bvec2', 'f32', 'i32', 'u32', 'bool'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.castF32',
    label: '类型转换 · f32',
    en: 'f32(x)',
    name: 'f32',
    libraryName: 'f32',
    search: ['构造与转换', '类型转换', 'cast', '转为 f32', 'f32'],
    types: ['<N extends GenDim, T extends i32 | u32 | bool>(a: gen<N, T>): gen<N, f32>'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.castI32',
    label: '类型转换 · i32',
    en: 'i32(x)',
    name: 'i32',
    libraryName: 'i32',
    search: ['构造与转换', '类型转换', 'cast', '转为 i32', 'i32'],
    types: ['<N extends GenDim, T extends f32 | u32 | bool>(a: gen<N, T>): gen<N, i32>'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.castU32',
    label: '类型转换 · u32',
    en: 'u32(x)',
    name: 'u32',
    libraryName: 'u32',
    search: ['构造与转换', '类型转换', 'cast', '转为 u32', 'u32'],
    types: ['<N extends GenDim, T extends f32 | i32 | bool>(a: gen<N, T>): gen<N, u32>'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.castBool',
    label: '类型转换 · bool',
    en: 'bool(x)',
    name: 'bool',
    libraryName: 'bool',
    search: ['构造与转换', '类型转换', 'cast', '转为 bool', 'bool'],
    types: ['<N extends GenDim, T extends Num>(a: gen<N, T>): gen<N, bool>'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.bitcastF32',
    label: '位重解释 · f32',
    en: 'bitcast<f32>',
    name: 'bitcast<f32>',
    libraryName: 'bitcast<f32>',
    search: ['构造与转换', '位重解释', 'bitcast', 'f32'],
    types: ['<N extends GenDim, T extends Int>(a: gen<N, T>): gen<N, f32>'],
    params: { a: { default: 1065353216 } },
  },
  {
    kind: 'wgsl.bitcastI32',
    label: '位重解释 · i32',
    en: 'bitcast<i32>',
    name: 'bitcast<i32>',
    libraryName: 'bitcast<i32>',
    search: ['构造与转换', '位重解释', 'bitcast', 'i32'],
    types: ['<N extends GenDim, T extends f32 | u32>(a: gen<N, T>): gen<N, i32>'],
    params: { a: { f32: 1, u32: 1065353216 } },
  },
  {
    kind: 'wgsl.bitcastU32',
    label: '位重解释 · u32',
    en: 'bitcast<u32>',
    name: 'bitcast<u32>',
    libraryName: 'bitcast<u32>',
    search: ['构造与转换', '位重解释', 'bitcast', 'u32'],
    types: ['<N extends GenDim, T extends f32 | i32>(a: gen<N, T>): gen<N, u32>'],
    params: { a: { f32: 1, i32: 1065353216 } },
  },
])
