import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

export const frontFacingNode: NodeDefinition = defineNode({
  kind: 'frontFacing',
  label: '正背面',
  en: 'Front Facing',
  group: '几何与视角',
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
