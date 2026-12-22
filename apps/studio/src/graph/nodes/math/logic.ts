/**
 * 比较、布尔逻辑运算与条件选择节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 数值比较、逻辑运算、条件选择与布尔向量规约（`all`/`any`）节点列表。 */
export const logicNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.eq',
    label: '等于',
    name: '==',
    types: ['<N extends GenDim, T>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25, bool: 1 }, b: { f32: 0.5, bool: 0 } },
  },
  {
    kind: 'wgsl.notEqual',
    label: '不等于',
    name: '!=',
    types: ['<N extends GenDim, T>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25, bool: 1 }, b: { f32: 0.5, bool: 0 } },
  },
  {
    kind: 'wgsl.lessThan',
    label: '小于',
    name: '<',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.5 } },
  },
  {
    kind: 'wgsl.lessEqual',
    label: '小于等于',
    name: '<=',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.5 } },
  },
  {
    kind: 'wgsl.greaterThan',
    label: '大于',
    name: '>',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.5 } },
  },
  {
    kind: 'wgsl.greaterEqual',
    label: '大于等于',
    name: '>=',
    types: ['<N extends GenDim, T extends Num>(a: T | gen<N, T>, b: T | gen<N, T>): gen<N, bool>'],
    params: { a: { f32: 0.25 }, b: { f32: 0.5 } },
  },
  {
    kind: 'wgsl.logicalNot',
    label: '逻辑非',
    name: '!',
    types: ['<N extends GenDim>(a: gen<N, bool>): gen<N, bool>'],
    params: { a: { default: 1 } },
  },
  {
    kind: 'wgsl.logicalAnd',
    label: '逻辑与',
    name: '&&',
    types: ['(a: bool, b: bool): bool'],
    params: { a: { default: 1 }, b: { default: 0 } },
  },
  {
    kind: 'wgsl.logicalOr',
    label: '逻辑或',
    name: '||',
    types: ['(a: bool, b: bool): bool'],
    params: { a: { default: 1 }, b: { default: 0 } },
  },
  {
    kind: 'wgsl.all',
    label: '全部分量为真',
    en: 'all(gen<N, bool>)',
    name: 'all',
    description: '判断布尔值或布尔向量是否全部分量为真，连线时内部自动推断维度。',
    search: ['比较与逻辑', 'vecN', 'vec<N, bool>', 'all', '全真'],
    types: ['<N extends GenDim>(a: gen<N, bool>): bool'],
    params: { a: { default: 'unit' } },
  },
  {
    kind: 'wgsl.any',
    label: '任意分量为真',
    en: 'any(gen<N, bool>)',
    name: 'any',
    description: '判断布尔值或布尔向量是否存在真值分量，连线时内部自动推断维度。',
    search: ['比较与逻辑', 'vecN', 'vec<N, bool>', 'any', '任一为真'],
    types: ['<N extends GenDim>(a: gen<N, bool>): bool'],
    params: { a: { default: 'unit' } },
  },
  {
    kind: 'wgsl.select',
    label: '条件选择',
    name: 'select',
    nativeScalarInputs: [2],
    types: ['<N extends GenDim, T>(a: T | gen<N, T>, b: T | gen<N, T>, c: bool | gen<N, bool>): gen<N, T>'],
    params: {
      a: { f32: 0, bool: 1 },
      b: { f32: 1, bool: 0 },
      c: { label: '条件', default: 1 },
    },
  },
])
