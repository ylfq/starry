import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import { readSpaceMode, SPACE_MODE_OPTIONS, transformDirection4, transformPoint4 } from './helpers'

export const localToViewNode: NodeDefinition = defineNode({
  kind: 'localToView',
  label: '坐标本地转观察',
  en: 'Local → View',
  group: '坐标变换',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将模型本地空间的坐标点、法线或方向向量转换至相机观察（View）空间（底层直接复用内置 Uniform modelViewMatrix / cameraViewMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '本地向量',
      type: 'color',
      description: '待转换的本地空间坐标/向量；未连线时默认取网格本地位置或本地法线',
    },
  ],
  output: 'color',
  outputLabel: '观察向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nLocal = inputs.input('coord', ops.builtin('normalLocal'))
      const worldN = ops.mul(ops.uniform('builtin:uni:modelNormalMatrix', 'mat3'), nLocal)
      const viewMat = ops.uniform('builtin:uni:cameraViewMatrix', 'mat4')
      return ops.normalize(transformDirection4(ops, viewMat, worldN))
    }
    const mvMat = ops.uniform('builtin:uni:modelViewMatrix', 'mat4')
    if (mode === 'direction') {
      const dirLocal = inputs.input('coord', ops.builtin('normalLocal'))
      return transformDirection4(ops, mvMat, dirLocal)
    }
    const posLocal = inputs.input('coord', ops.builtin('positionLocal'))
    return transformPoint4(ops, mvMat, posLocal)
  },
})
