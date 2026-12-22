/** 「菲涅尔（Fresnel）」掠射角边缘衰减系数节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 计算视线与表面法线夹角的菲涅尔边缘反射/发光衰减系数节点。 */
export const fresnelNode: NodeDefinition = defineNode({
  kind: 'fresnel',
  label: '菲涅尔',
  en: 'Fresnel',
  color: '#73b4cf',
  description:
    '计算视线方向与表面法线掠射角的菲涅尔边缘衰减系数（未连线时默认采用世界空间法线与视线；也可接入任意同一空间的法线与视线向量）。',
  defaultPreview: true,
  spatial: true,
  wrapOutput: true,
  inputs: [
    { key: 'normal', label: '法线', type: 'color', description: '表面法线向量；未连线时默认取世界法线' },
    { key: 'viewDir', label: '视线方向', type: 'color', description: '指向相机的视线向量；未连线时默认取世界视线方向' },
  ],
  output: 'scalar',
  outputLabel: '系数',
  params: [
    rangeParam('power', '衰减指数', 3, 0.1, 16, 0.05, {
      softRange: true,
      description: '指数越大边缘高光越窄越锐利',
    }),
    rangeParam('bias', '正视偏置', 0, 0, 1, 0.01, {
      description: '垂直正视表面时的最小反射基础值（类似电介质 F0）',
    }),
  ],
  compile({ ops, inputs }) {
    const fallbackN = ops.builtin('normalWorld')
    const camPos = ops.uniform('builtin:uni:cameraPosition', 'color')
    const fallbackV = ops.normalize(ops.sub(camPos, ops.builtin('positionWorld')))
    const n = ops.normalize(inputs.input('normal', fallbackN))
    const v = ops.normalize(inputs.input('viewDir', fallbackV))
    const ndotv = ops.clamp(ops.dot(n, v), 0, 1)
    const factor = ops.pow(ops.sub(1, ndotv), ops.max(inputs.scalar('power'), 0.001))
    return ops.clamp(ops.mix(inputs.scalar('bias'), 1, factor), 0, 1)
  },
})
