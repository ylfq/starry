import type { NodeDefinition } from '../../GraphTypes'
import { defineNoiseNode, seedParam } from './NoiseNodeFactory'
import { value2Helper } from './NoiseWgsl2D'
import { value3Helper } from './NoiseWgsl3D'

export const valueNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'valueNoise',
  label: '值噪声',
  en: 'Value Noise',
  color: '#a098cd',
  description: '在整数晶格顶点生成随机值并做五次多项式平滑插值，输出 [0, 1]。',
  params: [seedParam()],
  includes2D: [value2Helper],
  includes3D: [value3Helper],
  wgsl2D: 'starryValue2(coord, seed)',
  wgsl3D: 'starryValue3(coord, seed)',
})
