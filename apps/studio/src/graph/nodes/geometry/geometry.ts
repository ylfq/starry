/**
 * 网格几何聚合纯输出节点（`geometry`）。
 * 统一聚合本地位置、法线、MikkTSpace 切线标架、正背面、顶点色、硬件顶点/实例索引及骨骼蒙皮索引与权重，
 * 与「UV 坐标」节点共同 100% 覆盖 Three.js 全部内置网格顶点属性与片元几何内建量，并按端口惰性求值。
 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 聚合输出三维网格本地位置、法线、切线标架、正背面、顶点色、顶点/实例索引与骨骼蒙皮属性的纯输出节点。 */
export const geometryNode: NodeDefinition = defineNode({
  kind: 'geometry',
  label: '网格几何',
  en: 'Geometry',
  color: '#6fa8d2',
  description:
    '纯输出网格本地空间顶点位置、法线、MikkTSpace 切线/副切线/手性 W、正背面标记、顶点颜色、顶点/实例索引及骨骼蒙皮索引与权重（如需转换至世界或观察空间，请连接「空间变换」节点）。',
  outputs: [
    { key: 'position', label: '本地位置', type: 'color' },
    { key: 'normal', label: '本地法线', type: 'color' },
    { key: 'tangent', label: '本地切线', type: 'color' },
    { key: 'bitangent', label: '本地副切线', type: 'color' },
    { key: 'tangentSign', label: '切线手性 W', type: 'scalar' },
    { key: 'frontFacing', label: '是否正面', type: 'bool' },
    { key: 'vertexColor', label: '顶点颜色', type: 'color' },
    { key: 'vertexAlpha', label: '顶点 Alpha', type: 'scalar' },
    { key: 'vertexIndex', label: '顶点索引', type: 'uint' },
    { key: 'instanceIndex', label: '实例索引', type: 'uint' },
    { key: 'skinIndex', label: '骨骼索引', type: 'uvec4' },
    { key: 'skinWeight', label: '骨骼权重', type: 'vec4' },
  ],
  previewType: 'color',
  spatial: true,
  compile({ ops }) {
    return lazySplitOutput('position', {
      position: () => ops.let(ops.builtin('positionLocal')),
      normal: () => ops.let(ops.builtin('normalLocal')),
      tangent: () => ops.let(ops.builtin('tangentLocal')),
      bitangent: () => ops.let(ops.builtin('bitangentLocal')),
      tangentSign: () => ops.let(ops.comp(ops.attribute('builtin:attr:tangent', 'vec4'), 'w')),
      frontFacing: () => ops.let(ops.builtin('frontFacing')),
      vertexColor: () => ops.let(ops.builtin('vertexColor')),
      vertexAlpha: () => ops.let(ops.builtin('vertexAlpha')),
      vertexIndex: () => ops.let(ops.builtin('vertexIndex')),
      instanceIndex: () => ops.let(ops.builtin('instanceIndex')),
      skinIndex: () => ops.let(ops.attribute('builtin:attr:skinIndex', 'uvec4')),
      skinWeight: () => ops.let(ops.attribute('builtin:attr:skinWeight', 'vec4')),
    })
  },
})
