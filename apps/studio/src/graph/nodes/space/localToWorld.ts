import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import { readSpaceMode, SPACE_MODE_OPTIONS, transformDirection4, transformPoint4 } from './helpers'

export const localToWorldNode: NodeDefinition = defineNode({
  kind: 'localToWorld',
  label: '坐标本地转世界',
  en: 'Local → World',
  group: '坐标变换',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将模型本地空间的三维坐标点、法线或方向向量转换至世界空间（底层直接复用内置 Uniform modelWorldMatrix / modelNormalMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '本地向量',
      type: 'color',
      description: '待转换的本地空间坐标/向量；未连线时默认取网格本地位置或本地法线',
    },
  ],
  output: 'color',
  outputLabel: '世界向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
      description: '坐标点受平移/旋转/缩放影响；法线使用逆转置法线矩阵并归一化；方向仅受旋转与缩放影响',
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nLocal = inputs.input('coord', ops.builtin('normalLocal'))
      const normalMat = ops.uniform('builtin:uni:modelNormalMatrix', 'mat3')
      return ops.normalize(ops.mul(normalMat, nLocal))
    }
    const worldMat = ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')
    if (mode === 'direction') {
      const dirLocal = inputs.input('coord', ops.builtin('normalLocal'))
      return transformDirection4(ops, worldMat, dirLocal)
    }
    const posLocal = inputs.input('coord', ops.builtin('positionLocal'))
    return transformPoint4(ops, worldMat, posLocal)
  },
})
