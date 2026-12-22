/** 「几何位置（Position）」网格本地顶点坐标输入节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

/** 输出三维网格顶点本地空间几何坐标（`positionLocal`）的节点。 */
export const positionNode: NodeDefinition = defineNode({
  kind: 'position',
  label: '几何位置',
  en: 'Position',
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
