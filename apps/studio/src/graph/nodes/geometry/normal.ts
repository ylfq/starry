/** 「几何法线（Normal）」网格本地单位法线输入节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

/** 输出三维网格表面本地空间单位几何法线（`normalLocal`）的节点。 */
export const normalNode: NodeDefinition = defineNode({
  kind: 'normal',
  label: '几何法线',
  en: 'Normal',
  color: '#6fa8d2',
  description:
    '读取网格表面的本地空间单位几何法线（不包含空间转换；如需转换至世界或观察空间，请连接「坐标变换」分组节点）。',
  output: 'color',
  outputLabel: '本地法线',
  spatial: true,
  wrapOutput: true,
  compile({ ops }) {
    return ops.builtin('normalLocal')
  },
})
