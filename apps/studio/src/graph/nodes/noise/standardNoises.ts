/**
 * 4 个单输出 2D/3D 标准程序化噪声节点（白噪声、值噪声、柏林噪声、单纯形噪声）。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNoiseNode, seedParam } from './NoiseNodeFactory'
import { perlin2Helper, simplex2Helper, value2Helper, white2Helper } from './NoiseWgsl2D'
import { perlin3Helper, simplex3Helper, value3Helper, white3Helper } from './NoiseWgsl3D'

/** 2D/3D 无相关哈希白噪声节点定义。 */
export const whiteNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'whiteNoise',
  label: '白噪声',
  en: 'White',
  color: '#a3aeb5',
  description: '对输入坐标做无相关哈希，输出 [0, 1] 均匀随机值（配合 floor 与缩放可生成像素格噪点）。',
  params: [seedParam()],
  includes2D: [white2Helper],
  includes3D: [white3Helper],
  wgsl2D: 'starryWhite2(coord, seed)',
  wgsl3D: 'starryWhite3(coord, seed)',
})

/** 2D/3D 晶格五次平滑值噪声节点定义。 */
export const valueNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'valueNoise',
  label: '值噪声',
  en: 'Value',
  color: '#a098cd',
  description: '在整数晶格顶点生成随机值并做五次多项式平滑插值，输出 [0, 1]。',
  params: [seedParam()],
  includes2D: [value2Helper],
  includes3D: [value3Helper],
  wgsl2D: 'starryValue2(coord, seed)',
  wgsl3D: 'starryValue3(coord, seed)',
})

/** 2D/3D 经典晶格梯度柏林噪声节点定义。 */
export const perlinNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'perlinNoise',
  label: '柏林噪声',
  en: 'Perlin',
  color: '#95a3d6',
  description: '经典晶格梯度噪声，平滑自然，支持二维与三维坐标，输出映射到 [0, 1]。',
  params: [seedParam()],
  includes2D: [perlin2Helper],
  includes3D: [perlin3Helper],
  wgsl2D: 'clamp(0.5 + 0.5 * starryPerlin2(coord, seed), 0.0, 1.0)',
  wgsl3D: 'clamp(0.5 + 0.5 * starryPerlin3(coord, seed), 0.0, 1.0)',
})

/** 2D/3D 单纯形晶格各向同性梯度噪声节点定义。 */
export const simplexNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'simplexNoise',
  label: '单纯形噪声',
  en: 'Simplex',
  color: '#7fb5c9',
  description: '基于单纯形晶格的各向同性梯度噪声，无网格轴向伪影，输出映射到 [0, 1]。',
  params: [seedParam()],
  includes2D: [simplex2Helper],
  includes3D: [simplex3Helper],
  wgsl2D: 'clamp(0.5 + 0.5 * starrySimplex2(coord, seed), 0.0, 1.0)',
  wgsl3D: 'clamp(0.5 + 0.5 * starrySimplex3(coord, seed), 0.0, 1.0)',
})
