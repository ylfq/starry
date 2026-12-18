import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import { readSpaceMode, SPACE_MODE_OPTIONS, transformDirection4, transformPoint4 } from './helpers'

export const worldToViewNode: NodeDefinition = defineNode({
  kind: 'worldToView',
  label: '坐标世界转观察',
  en: 'World → View',
  group: '坐标变换',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将世界空间的坐标点、法线或方向向量转换至相机观察（View）空间（底层直接复用内置 Uniform cameraViewMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '世界向量',
      type: 'color',
      description: '待转换的世界空间坐标/向量；未连线时默认取世界位置或世界法线',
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
    const viewMat = ops.uniform('builtin:uni:cameraViewMatrix', 'mat4')
    if (mode === 'normal') {
      const nWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return ops.normalize(transformDirection4(ops, viewMat, nWorld))
    }
    if (mode === 'direction') {
      const dirWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return transformDirection4(ops, viewMat, dirWorld)
    }
    const posWorld = inputs.input('coord', ops.builtin('positionWorld'))
    return transformPoint4(ops, viewMat, posWorld)
  },
})
