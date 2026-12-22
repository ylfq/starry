/** 「正背面（Front Facing）」片元朝向判断节点定义。 */

import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

/** 读取 WebGPU 片元着色器正背面布尔标记（`@builtin(front_facing)`）的节点。 */
export const frontFacingNode: NodeDefinition = defineNode({
  kind: 'frontFacing',
  label: '正背面',
  en: 'Front Facing',
  color: '#6fa8d2',
  description: '判断当前渲染片元是否朝向相机正面（配合「条件选择」与双面材质渲染可为网格正反两面赋予不同材质）。',
  output: 'bool',
  outputLabel: '是否正面',
  spatial: true,
  wrapOutput: true,
  compile({ ops }) {
    return ops.builtin('frontFacing')
  },
})
