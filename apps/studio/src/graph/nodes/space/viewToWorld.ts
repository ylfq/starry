import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import { readSpaceMode, SPACE_MODE_OPTIONS, transformDirection4, transformPoint4 } from './helpers'

export const viewToWorldNode: NodeDefinition = defineNode({
  kind: 'viewToWorld',
  label: '坐标观察转世界',
  en: 'View → World',
  group: '坐标变换',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将相机观察（View）空间的坐标点、法线或方向向量转换至世界空间（底层直接复用内置 Uniform cameraWorldMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '观察向量',
      type: 'color',
      description: '待转换的相机观察空间坐标或方向向量',
    },
  ],
  output: 'color',
  outputLabel: '世界向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    const camWorldMat = ops.uniform('builtin:uni:cameraWorldMatrix', 'mat4')
    const v = inputs.input('coord', mode === 'point' ? ops.zero('color') : ops.vec('color', ops.n(0), ops.n(0), ops.n(1)))
    if (mode === 'normal') {
      return ops.normalize(transformDirection4(ops, camWorldMat, v))
    }
    if (mode === 'direction') {
      return transformDirection4(ops, camWorldMat, v)
    }
    return transformPoint4(ops, camWorldMat, v)
  },
})
