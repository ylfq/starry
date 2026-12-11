import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

export const uvNode: NodeDefinition = defineNode({
  kind: 'uv',
  label: 'UV 坐标',
  en: 'UV Coordinates',
  group: '输入',
  color: '#6fa8d2',
  description: '提供 [0, 1] 范围的二维采样坐标。配合「变换矩阵」与「坐标变换」节点可实现位移、旋转与缩放。',
  output: 'uv',
  spatial: true,
  wrapOutput: true,
  compile({ uv }) {
    return uv
  },
})
