import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import {
  readSpaceMode,
  SPACE_MODE_OPTIONS,
  transformDirection4,
  transformPoint4,
  transformUpper3Transpose,
} from './helpers'

export const worldToLocalNode: NodeDefinition = defineNode({
  kind: 'worldToLocal',
  label: '坐标世界转本地',
  en: 'World → Local',
  group: '坐标变换',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将世界空间的三维坐标点、法线或方向向量反变换回模型本地空间（底层直接复用内置 Uniform modelWorldMatrixInverse / modelWorldMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '世界向量',
      type: 'color',
      description: '待转换的世界空间坐标/向量；未连线时默认取世界位置或世界法线',
    },
  ],
  output: 'color',
  outputLabel: '本地向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
      description: '坐标点含逆平移；法线通过世界矩阵转置精确还原非均匀缩放法线；方向不含平移',
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nWorld = inputs.input('coord', ops.builtin('normalWorld'))
      const worldMat = ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')
      return ops.normalize(transformUpper3Transpose(ops, worldMat, nWorld))
    }
    const invWorldMat = ops.uniform('builtin:uni:modelWorldMatrixInverse', 'mat4')
    if (mode === 'direction') {
      const dirWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return transformDirection4(ops, invWorldMat, dirWorld)
    }
    const posWorld = inputs.input('coord', ops.builtin('positionWorld'))
    return transformPoint4(ops, invWorldMat, posWorld)
  },
})
