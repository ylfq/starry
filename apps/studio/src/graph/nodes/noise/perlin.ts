import type { NodeDefinition } from '../../GraphTypes'
import { defineNoiseNode, seedParam } from './NoiseNodeFactory'
import { perlin2Helper } from './NoiseWgsl2D'
import { perlin3Helper } from './NoiseWgsl3D'

export const perlinNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'perlinNoise',
  label: '柏林噪声',
  en: 'Perlin Noise',
  color: '#95a3d6',
  description: '经典晶格梯度噪声，平滑自然，支持二维与三维坐标，输出映射到 [0, 1]。',
  params: [seedParam()],
  includes2D: [perlin2Helper],
  includes3D: [perlin3Helper],
  wgsl2D: 'clamp(0.5 + 0.5 * starryPerlin2(coord, seed), 0.0, 1.0)',
  wgsl3D: 'clamp(0.5 + 0.5 * starryPerlin3(coord, seed), 0.0, 1.0)',
})
