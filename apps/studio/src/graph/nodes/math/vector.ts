/**
 * 向量点积、叉积、长度、距离、归一化、反射、折射、朝向与分量索引节点。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineTypedMathNodes } from './TypedMathNodeFactory'

/** 向量几何与偏导运算节点列表（提取分量、点积、叉积、长度、距离、归一化、反射折射与屏幕偏导）。 */
export const vectorNodes: readonly NodeDefinition[] = defineTypedMathNodes([
  {
    kind: 'wgsl.element',
    label: '提取分量',
    en: 'vec<N, T>[i]',
    name: 'Index',
    description: '按整数索引提取任意向量 vec<N, T> 的单个分量，连线时内部自动推断具体类型。',
    search: ['向量与几何', 'vecN', 'vec<N, T>', 'index', 'element', '索引', '下标'],
    types: ['<N, T>(a: vec<N, T>, b: i32): T'],
    params: { a: { default: 'unit' }, b: { label: '分量索引', default: 0 } },
  },
  {
    kind: 'wgsl.dot',
    label: '点积',
    en: 'dot(vec<N, Num>)',
    name: 'dot',
    description: '计算两个同维数值向量的内积，连线时内部自动推断具体类型。',
    search: ['向量与几何', 'vecN', 'vec<N, T>', 'vec<N, Num>', 'dot', '点积', '内积'],
    types: ['<N, T extends Num>(a: vec<N, T>, b: vec<N, T>): T'],
    params: { a: { default: 'unit' }, b: { default: 'unit' } },
  },
  {
    kind: 'wgsl.cross',
    label: '叉积',
    name: 'cross',
    types: ['(a: vec<3, f32>, b: vec<3, f32>): vec<3, f32>'],
    params: { a: { default: [1, 0, 0] }, b: { default: [0, 1, 0] } },
  },
  {
    kind: 'wgsl.length',
    label: '长度',
    en: 'length(gen<N, f32>)',
    name: 'length',
    description: '计算浮点标量或向量的欧氏长度，连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'length', '模长', '长度'],
    types: ['<N extends GenDim>(a: gen<N, f32>): f32'],
    params: { a: { default: 'unit' } },
  },
  {
    kind: 'wgsl.distance',
    label: '两点距离',
    en: 'distance(gen<N, f32>)',
    name: 'distance',
    description: '计算两点之间的欧氏距离，连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'distance', '距离'],
    types: ['<N extends GenDim>(a: gen<N, f32>, b: gen<N, f32>): f32'],
    params: {
      a: { default: ({ width }) => (width === 1 ? 0.5 : [1, ...Array<number>(width - 1).fill(0)]) },
      b: { default: 'unit1' },
    },
  },
  {
    kind: 'wgsl.normalize',
    label: '归一化',
    en: 'normalize(vec<N, f32>)',
    name: 'normalize',
    description: '将非零浮点向量缩放为单位长度（零向量保留为零），连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'normalize', '单位化'],
    types: ['<N>(a: vec<N, f32>): vec<N, f32>'],
    params: { a: { default: 'unit' } },
  },
  {
    kind: 'wgsl.reflect',
    label: '反射方向',
    en: 'reflect(vec<N, f32>)',
    name: 'reflect',
    description: '按表面法线计算入射向量的反射方向，连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'reflect', '反射'],
    types: ['<N>(a: vec<N, f32>, b: vec<N, f32>): vec<N, f32>'],
    params: { a: { default: 'unit' }, b: { default: 'unit1' } },
  },
  {
    kind: 'wgsl.refract',
    label: '折射方向',
    en: 'refract(vec<N, f32>)',
    name: 'refract',
    description: '按表面法线与折射率比计算入射向量的折射方向，连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'refract', '折射'],
    types: ['<N>(a: vec<N, f32>, b: vec<N, f32>, c: f32): vec<N, f32>'],
    params: {
      a: { default: 'unit' },
      b: { default: 'unit1' },
      c: { label: '折射率比', default: 0.75 },
    },
  },
  {
    kind: 'wgsl.faceForward',
    label: '调整法线朝向',
    en: 'faceForward(vec<N, f32>)',
    name: 'faceForward',
    description: '依据参考法线定向调整法线朝向，连线时内部自动推断维度。',
    search: ['向量与几何', 'vecN', 'vec<N, f32>', 'faceForward', '法线'],
    types: ['<N>(a: vec<N, f32>, b: vec<N, f32>, c: vec<N, f32>): vec<N, f32>'],
    params: {
      a: { default: 'unit' },
      b: { default: 'unit1' },
      c: { label: '参考法线', default: 'unit' },
    },
  },
])
