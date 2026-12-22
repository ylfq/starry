/** 「细胞噪声（Voronoi / Worley）」多输出 2D/3D 晶格特征点噪声节点定义。 */

import { bindingDim } from '../../../adapters/wgslTypeDomain'
import { arg, op, type MathSpec } from '../../../math'
import { splitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeCompiler, NodeDefinition } from '../../GraphTypes'
import { jitterParam, noiseGroup, seedParam } from './NoiseNodeFactory'
import { voronoi2Helper } from './NoiseWgsl2D'
import { voronoi3Helper } from './NoiseWgsl3D'

const voronoiParams = [jitterParam(), seedParam()]

/** 单次计算同步输出最近距离 F1、次近距离 F2、晶胞边界与随机晶胞 ID 的细胞噪声节点。 */
export const voronoiNoiseNode: NodeDefinition = defineNode({
  kind: 'voronoiNoise',
  label: '细胞噪声',
  en: 'Voronoi Noise',
  group: noiseGroup,
  color: '#8cb6ac',
  description: 'Worley / Voronoi 细胞噪声，单次计算同时输出最近特征点距离 F1、次近距离 F2 与晶胞随机值。',
  defaultPreview: true,
  spatial: connected => !connected.has('coord'),
  previewType: 'scalar',
  types: ['<N extends 2 | 3>(coord: vec<N, f32>, jitter: f32, seed: f32): (f1: f32, f2: f32, cell: f32)'],
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  monomorph({ clause, bindings }) {
    const dim = (bindingDim(bindings, clause, 'N') ?? 2) as 2 | 3
    const id = dim === 2 ? 'uv' : 'color'
    const includes = dim === 2 ? [voronoi2Helper] : [voronoi3Helper]
    const fn = dim === 2 ? 'starryVoronoi2' : 'starryVoronoi3'
    const mathSpec: MathSpec = op(
      `voronoiNoise:${id}`,
      '细胞噪声',
      `Voronoi ${dim}D`,
      noiseGroup,
      [arg('coord', id, 0, '坐标'), arg('jitter', 'scalar', 1, '随机度'), arg('seed', 'scalar', 0, '随机种子')],
      'color',
      `${fn}(coord, jitter, seed)`,
      { wgslIncludes: includes },
    )

    const compile: NodeCompiler = ({ uv, ops, inputs }) => {
      const defaultCoord = dim === 2 ? uv : ops.vec('color', ops.comp(uv, 'x'), ops.comp(uv, 'y'), ops.n(0))
      const coord = inputs.input('coord', defaultCoord)
      const raw = ops.let(
        ops.math(mathSpec, [coord, inputs.typed('jitter', 'scalar', [1]), inputs.typed('seed', 'scalar', [0])]),
      )
      const f1 = ops.let(ops.clamp(ops.comp(raw, 'x'), 0, 1))
      const f2 = ops.let(ops.clamp(ops.comp(raw, 'y'), 0, 1))
      const cell = ops.comp(raw, 'z')
      return splitOutput(f1, { f1, f2, cell })
    }

    return {
      en: `Voronoi ${dim}D`,
      inputs: [{ key: 'coord', label: '坐标', type: id }],
      outputs: [
        { key: 'f1', label: 'F1', type: 'scalar' },
        { key: 'f2', label: 'F2', type: 'scalar' },
        { key: 'cell', label: '细胞值', type: 'scalar' },
      ],
      params: voronoiParams,
      previewType: 'scalar',
      compile,
    }
  },
  compile({ ops }) {
    return ops.zero('scalar')
  },
})
