import type { NodeDefinition } from '../../GraphTypes'
import { defineNoiseNode, seedParam } from './NoiseNodeFactory'
import { simplex2Helper } from './NoiseWgsl2D'
import { simplex3Helper } from './NoiseWgsl3D'

export const simplexNoiseNode: NodeDefinition = defineNoiseNode({
  kind: 'simplexNoise',
  label: '单纯形噪声',
  en: 'Simplex Noise',
  color: '#7fb5c9',
  description: '基于单纯形晶格的各向同性梯度噪声，无网格轴向伪影，输出映射到 [0, 1]。',
  params: [seedParam()],
  includes2D: [simplex2Helper],
  includes3D: [simplex3Helper],
  wgsl2D: 'clamp(0.5 + 0.5 * starrySimplex2(coord, seed), 0.0, 1.0)',
  wgsl3D: 'clamp(0.5 + 0.5 * starrySimplex3(coord, seed), 0.0, 1.0)',
})
