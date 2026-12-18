import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

export const positionNode: NodeDefinition = defineNode({
  kind: 'position',
  label: '几何位置',
  en: 'Position',
  group: '几何与视角',
  color: '#6fa8d2',
  description:
    '读取网格顶点的本地空间三维几何坐标（不包含空间转换；如需世界/观察/裁剪空间坐标，请连接「坐标变换」分组中的空间转换节点）。',
  output: 'color',
  outputLabel: '本地位置',
  spatial: true,
  wrapOutput: true,
  compile({ ops }) {
    return ops.builtin('positionLocal')
  },
})
