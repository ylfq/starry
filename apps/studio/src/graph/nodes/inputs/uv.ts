/** 「UV 坐标（UV）」网格多通道纹理坐标输入节点定义。 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import type { NodeDefinition } from '../../GraphTypes'

/** 输出网格 `uv` / `uv1` / `uv2` / `uv3` 四通道二维纹理坐标与 `pointUV` 的纯输出节点。 */
export const uvNode: NodeDefinition = defineNode({
  kind: 'uv',
  label: 'UV 坐标',
  en: 'UV',
  color: '#6fa8d2',
  description:
    '多插槽直接输出网格顶点的 UV 0..3 纹理映射坐标通道（底层直接复用内置 Attribute uv / uv1..3 数据源）以及点精灵 PointUV。',
  outputs: [
    { key: 'uv0', label: 'UV 0', type: 'uv' },
    { key: 'uv1', label: 'UV 1', type: 'uv' },
    { key: 'uv2', label: 'UV 2', type: 'uv' },
    { key: 'uv3', label: 'UV 3', type: 'uv' },
    { key: 'pointUV', label: 'PointUV', type: 'uv' },
  ],
  previewType: 'uv',
  spatial: true,
  compile({ ops }) {
    return lazySplitOutput('uv0', {
      uv0: () => ops.let(ops.attribute('builtin:attr:uv', 'uv')),
      uv1: () => ops.let(ops.attribute('builtin:attr:uv1', 'uv')),
      uv2: () => ops.let(ops.attribute('builtin:attr:uv2', 'uv')),
      uv3: () => ops.let(ops.attribute('builtin:attr:uv3', 'uv')),
      pointUV: () => ops.let(ops.builtin('pointUV')),
    })
  },
})
