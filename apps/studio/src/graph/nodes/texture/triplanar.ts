/** 「三平面投射（Triplanar）」坐标生成与权重混合双节点定义。 */

import { bindingDim } from '../../../adapters/wgslTypeDomain'
import { splitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeCompiler, NodeDefinition } from '../../GraphTypes'

/** 由三维坐标与法线生成 X/Y/Z 三个正交投影平面 UV 与归一化混合权重的多输出节点。 */
export const triplanarCoordNode: NodeDefinition = defineNode({
  kind: 'triplanarCoord',
  label: '三平面坐标',
  en: 'Triplanar UV',
  color: '#8894c8',
  description:
    '由三维坐标与法线生成 X/Y/Z 三个正交投影平面的 2D UV 与归一化混合权重（可接入本地、世界或变形后的任意三维坐标与法线，未连线时默认取世界坐标与法线）。',
  spatial: true,
  previewType: 'color',
  inputs: [
    { key: 'position', label: '位置', type: 'color', description: '投影使用的三维坐标；未连线时默认取世界坐标' },
    { key: 'normal', label: '法线', type: 'color', description: '投影权重使用的三维法线；未连线时默认取世界法线' },
  ],
  outputs: [
    { key: 'uvX', label: 'X 面 UV', type: 'uv' },
    { key: 'uvY', label: 'Y 面 UV', type: 'uv' },
    { key: 'uvZ', label: 'Z 面 UV', type: 'uv' },
    { key: 'weights', label: '混合权重', type: 'color' },
  ],
  params: [
    rangeParam('scale', '平铺缩放', 2, 0.1, 20, 0.05, { softRange: true }),
    rangeParam('sharpness', '过渡锐度', 4, 1, 16, 0.1, {
      softRange: true,
      description: '数值越大，三轴投影面交界处的混合过渡带越窄',
    }),
  ],
  compile({ ops, inputs }) {
    const rawPos = inputs.input('position', ops.builtin('positionWorld'))
    const pos = ops.let(ops.mul(rawPos, inputs.scalar('scale')))
    const nrm = inputs.input('normal', ops.builtin('normalWorld'))
    const px = ops.comp(pos, 'x')
    const py = ops.comp(pos, 'y')
    const pz = ops.comp(pos, 'z')
    const uvX = ops.let(ops.vec('uv', pz, py))
    const uvY = ops.let(ops.vec('uv', px, pz))
    const uvZ = ops.let(ops.vec('uv', px, py))
    const an = ops.max(ops.abs(ops.normalize(nrm)), ops.vec('color', ops.n(1e-4)))
    const w = ops.let(ops.pow(an, ops.vec('color', ops.max(inputs.scalar('sharpness'), 0.1))))
    const wSum = ops.max(ops.add(ops.add(ops.comp(w, 'x'), ops.comp(w, 'y')), ops.comp(w, 'z')), 1e-5)
    const weights = ops.let(ops.div(w, wSum))
    return splitOutput(weights, { uvX, uvY, uvZ, weights })
  },
})

/** 按三平面权重对 X/Y/Z 三个投影面的采样结果执行加权混合的多态节点。 */
export const triplanarBlendNode: NodeDefinition = defineNode({
  kind: 'triplanarBlend',
  label: '三平面混合',
  en: 'Triplanar',
  color: '#8894c8',
  description: '按三平面权重混合 X / Y / Z 三个投影方向采样的标量或颜色结果。',
  types: ['<N extends 1 | 3>(x: gen<N, f32>, y: gen<N, f32>, z: gen<N, f32>, weights: vec<3, f32>): gen<N, f32>'],
  preferredFirst: 'color',
  idStyle: 'pivot',
  overloadable: true,
  signatureSelectable: true,
  wrapOutput: true,
  outputLabel: '混合值',
  monomorph({ clause, bindings }) {
    const dim = (bindingDim(bindings, clause, 'N') ?? 3) as 1 | 3
    const type = dim === 1 ? 'scalar' : 'color'
    const compile: NodeCompiler = ({ ops, inputs }) => {
      const w = ops.let(inputs.input('weights', ops.vec('color', ops.n(0.3333), ops.n(0.3333), ops.n(0.3334))))
      const wx = ops.comp(w, 'x')
      const wy = ops.comp(w, 'y')
      const wz = ops.comp(w, 'z')
      const vx = inputs.input('x', ops.zero(type))
      const vy = inputs.input('y', ops.zero(type))
      const vz = inputs.input('z', ops.zero(type))
      return ops.add(ops.add(ops.mul(vx, wx), ops.mul(vy, wy)), ops.mul(vz, wz))
    }
    return {
      inputs: [
        { key: 'x', label: 'X 轴值', type },
        { key: 'y', label: 'Y 轴值', type },
        { key: 'z', label: 'Z 轴值', type },
        { key: 'weights', label: '权重', type: 'color' },
      ],
      output: type,
      compile,
    }
  },
  compile({ ops }) {
    return ops.zero('color')
  },
})
