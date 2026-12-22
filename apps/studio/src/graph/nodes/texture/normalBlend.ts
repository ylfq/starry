/** 「法线混合（Normal Blend）」重定向法线贴图（RNM）融合节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 采用重定向法线贴图（RNM）算法叠加宏观基础法线与微观细节法线的节点。 */
export const normalBlendNode: NodeDefinition = defineNode({
  kind: 'normalBlend',
  label: '法线混合',
  en: 'Normal Blend',
  color: '#7c8ce0',
  description: '使用重定向法线贴图（RNM）算法混合宏观基础法线与微观细节法线，不损失基底曲面朝向。',
  defaultPreview: true,
  wrapOutput: true,
  inputs: [
    { key: 'base', label: '基础法线', type: 'color' },
    { key: 'detail', label: '细节法线', type: 'color' },
  ],
  output: 'color',
  outputLabel: '混合法线',
  params: [
    rangeParam('weight', '细节强度', 1, 0, 2, 0.01, {
      description: '细节法线叠加到基础法线上的强度权重',
    }),
  ],
  compile({ ops, inputs }) {
    const flat = ops.vec('color', ops.n(0.5), ops.n(0.5), ops.n(1))
    const up = ops.vec('color', ops.n(0), ops.n(0), ops.n(1))
    const n1 = ops.let(ops.normalize(ops.unpackNormal(inputs.input('base', flat))))
    const dRaw = ops.normalize(ops.unpackNormal(inputs.input('detail', flat)))
    const n2 = ops.let(ops.normalize(ops.mix(up, dRaw, ops.clamp(inputs.scalar('weight'), 0, 2))))
    const t = ops.let(ops.add(n1, up))
    const u = ops.let(ops.vec('color', ops.sub(0, ops.comp(n2, 'x')), ops.sub(0, ops.comp(n2, 'y')), ops.comp(n2, 'z')))
    const k = ops.div(ops.dot(t, u), ops.max(ops.comp(t, 'z'), 1e-4))
    const r = ops.normalize(ops.sub(ops.mul(t, k), u))
    return ops.packNormal(r)
  },
})
