/** 「高度转法线（Height to Normal）」标量高度场梯度编码节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 对标量高度场求屏幕空间偏导并编码为 `[0, 1]` 切线空间 RGB 法线贴图的节点。 */
export const heightToNormalNode: NodeDefinition = defineNode({
  kind: 'heightToNormal',
  label: '高度转法线',
  en: 'Height → Nrm',
  color: '#7c8ce0',
  description: '对标量高度场求梯度并编码为 [0, 1] 切线空间 RGB 法线贴图，可直接预览、混合或接入材质「法线」端口。',
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  inputs: [{ key: 'height', label: '高度场', type: 'scalar' }],
  output: 'color',
  outputLabel: '法线',
  params: [
    rangeParam('strength', '凹凸强度', 1.2, -5, 5, 0.02, {
      softRange: true,
      description: '高度梯度转换为切线法线斜率的放大倍率',
    }),
  ],
  compile({ ops, inputs }) {
    const h = ops.let(inputs.input('height', ops.n(0.5)))
    const dx = ops.dpdx(h)
    const dy = ops.dpdy(h)
    const scale = ops.let(ops.mul(inputs.scalar('strength'), -12))
    const n = ops.normalize(ops.vec('color', ops.mul(dx, scale), ops.mul(dy, scale), ops.n(1)))
    return ops.packNormal(n)
  },
})
