/**
 * 顶点索引与实例化网格索引节点（`vertexIndex`）。
 * 1:1 对应 WGSL 硬件内建 `@builtin(vertex_index)` 与 `@builtin(instance_index)`（连入浮点端口时由类型求解器自动宽化为 `f32`）。
 */

import { splitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 输出 WebGPU 原生顶点索引与实例化绘制索引（`u32`）的节点。 */
export const vertexIndexNode: NodeDefinition = defineNode({
  kind: 'vertexIndex',
  label: '顶点与实例索引',
  en: 'Vert / Inst',
  color: '#6fa8d2',
  description:
    '读取 WebGPU 原生顶点索引 vertexIndex 与实例化绘制索引 instanceIndex（u32，连入浮点运算时自动隐式转换为 f32）。',
  outputs: [
    { key: 'vertex', label: '顶点索引', type: 'uint' },
    { key: 'instance', label: '实例索引', type: 'uint' },
  ],
  previewType: 'uint',
  spatial: true,
  compile({ ops }) {
    const vertex = ops.let(ops.builtin('vertexIndex'))
    const instance = ops.let(ops.builtin('instanceIndex'))
    return splitOutput(vertex, { vertex, instance })
  },
})
