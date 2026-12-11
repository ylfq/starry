import type { NodeDefinition } from '../../GraphTypes'
import { defineNoiseNode, seedParam } from './NoiseNodeFactory'
import { white2Helper } from './NoiseWgsl2D'
import { white3Helper } from './NoiseWgsl3D'

export const whiteNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'whiteNoise',
  label: '白噪声',
  en: 'White Noise',
  color: '#a3aeb5',
  description: '对输入坐标做无相关哈希，输出 [0, 1] 均匀随机值（配合 floor 与缩放可生成像素格噪点）。',
  params: [seedParam()],
  includes2D: [white2Helper],
  includes3D: [white3Helper],
  wgsl2D: 'starryWhite2(coord, seed)',
  wgsl3D: 'starryWhite3(coord, seed)',
})
