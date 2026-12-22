/**
 * 本地空间几何切线、副切线与手性符号节点（`tangent`）。
 * 输出网格本地空间的 MikkTSpace 正交切线标架（手性 W 直接复用内置 Attribute `tangent.w`）。
 */

import { splitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 输出网格本地 MikkTSpace 单位切线、副切线与手性符号 W 的节点。 */
export const tangentNode: NodeDefinition = defineNode({
  kind: 'tangent',
  label: '几何切线',
  en: 'Tangent',
  color: '#6fa8d2',
  description:
    '读取网格本地空间的 MikkTSpace 单位切线、副切线与手性符号 W（不包含空间转换；配合「坐标变换」分组可转换至任意空间）。',
  outputs: [
    { key: 'tangent', label: '切线', type: 'color' },
    { key: 'bitangent', label: '副切线', type: 'color' },
    { key: 'sign', label: '手性 W', type: 'scalar' },
  ],
  previewType: 'color',
  spatial: true,
  compile({ ops }) {
    const tangent = ops.let(ops.builtin('tangentLocal'))
    const bitangent = ops.let(ops.builtin('bitangentLocal'))
    const sign = ops.let(ops.comp(ops.attribute('builtin:attr:tangent', 'vec4'), 'w'))
    return splitOutput(tangent, { tangent, bitangent, sign })
  },
})
