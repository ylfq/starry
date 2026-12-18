/**
 * 2D / 3D 原生 WGSL 噪声节点工厂与公共参数声明。
 * 统一封装坐标维度多态（`vec2<f32>` / `vec3<f32>`）、缩略图默认开启与按需 WGSL 函数引入。
 */

import { bindingDim } from '../../../adapters/wgslTypeDomain'
import { arg, op, type MathInput, type MathSpec, type WgslHelper } from '../../../math'
import type { NodeCompiler, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam, type ParamSpec } from '../../ParamSpecs'

/** 噪声分类分组名称。 */
export const noiseGroup = '噪声'

/** 构造噪声节点的随机种子标量参数（支持软范围手动输入更大种子）。 */
export const seedParam = (): ParamSpec =>
  rangeParam('seed', '随机种子', 0, 0, 100, 1, { softRange: true, description: '控制随机分布形态的种子偏移值' })

/** 构造 Voronoi 细胞噪声的网格特征点抖动随机度参数（0 为规则网格，1 为最大随机偏移）。 */
export const jitterParam = (): ParamSpec =>
  rangeParam('jitter', '随机度', 1, 0, 1, 0.01, { description: '特征点在网格单元内的随机偏移程度（0 为规则网格）' })

/** 单输出 2D/3D 噪声节点的声明规格。 */
export interface NoiseNodeSpec {
  kind: string
  label: string
  en: string
  color: string
  description: string
  params: ParamSpec[]
  includes2D: readonly WgslHelper[]
  includes3D: readonly WgslHelper[]
  wgsl2D: string
  wgsl3D: string
  wgslBody?: boolean
}

/** 将噪声标量参数规格转换为编译期 `MathInput`。 */
function paramToMathInput(param: ParamSpec): MathInput {
  if (param.type === 'range') {
    return arg(param.key, param.valueType ?? 'scalar', param.default, param.label)
  }
  throw new Error(`噪声参数仅支持标量范围参数: ${param.key}`)
}

/** 定义基础 2D / 3D 原生 WGSL 噪声节点（不内置坐标变换参数，辅助函数按需引入去重）。 */
export function defineNoiseNode(spec: NoiseNodeSpec): NodeDefinition {
  const paramInputs = spec.params.map(paramToMathInput)
  const extraParams = paramInputs.map(p => `, ${p.key}: f32`).join('')

  return defineNode({
    kind: spec.kind,
    label: spec.label,
    en: spec.en,
    group: noiseGroup,
    color: spec.color,
    description: spec.description,
    defaultPreview: true,
    spatial: connected => !connected.has('coord'),
    readout: true,
    types: [`<N extends 2 | 3>(coord: vec<N, f32>${extraParams}): f32`],
    idStyle: 'pivot',
    overloadable: true,
    signatureSelectable: true,
    monomorph({ clause, bindings }) {
      const dim = (bindingDim(bindings, clause, 'N') ?? 2) as 2 | 3
      const id = dim === 2 ? 'uv' : 'color'
      const includes = dim === 2 ? spec.includes2D : spec.includes3D
      const wgsl = dim === 2 ? spec.wgsl2D : spec.wgsl3D
      const mathSpec: MathSpec = op(
        `${spec.kind}:${id}`,
        spec.label,
        spec.en,
        noiseGroup,
        [arg('coord', id, 0, '坐标'), ...paramInputs],
        'scalar',
        wgsl,
        { wgslIncludes: includes, ...(spec.wgslBody ? { wgslBody: true } : {}) },
      )
      const compile: NodeCompiler = ({ uv, ops, inputs }) => {
        const defaultCoord = dim === 2 ? uv : ops.vec('color', ops.comp(uv, 'x'), ops.comp(uv, 'y'), ops.n(0))
        const coord = inputs.input('coord', defaultCoord)
        const args = [coord, ...paramInputs.map(p => inputs.typed(p.key, p.type, p.defaults))]
        return ops.math(mathSpec, args)
      }
      return {
        en: `${spec.en} ${dim}D`,
        inputs: [{ key: 'coord', label: '坐标', type: id }],
        output: 'scalar',
        outputLabel: '噪声值',
        params: spec.params,
        compile,
      }
    },
    compile({ ops }) {
      return ops.zero('scalar')
    },
  })
}
