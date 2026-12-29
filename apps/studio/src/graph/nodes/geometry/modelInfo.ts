/**
 * 模型信息聚合纯输出节点（`modelInfo`）。
 * 统一聚合当前网格实例的 9 个内置模型变换与包围信息（位置、缩放、朝向、观察位置、包围球半径及世界/逆世界/模型视图/法线矩阵），
 * 100% 复用内置 `Uniform`（`builtin:uni:model*`）数据源并按端口惰性求值。
 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 输出当前网格模型的位置、缩放、朝向、包围半径及 4 个变换矩阵的纯输出节点。 */
export const modelInfoNode: NodeDefinition = defineNode({
  kind: 'modelInfo',
  label: '模型信息',
  en: 'Model',
  color: '#739fd1',
  description:
    '纯输出当前渲染网格模型的世界位置、缩放、朝向、观察位置、包围球半径，以及世界矩阵、世界逆矩阵、模型视图矩阵与法线矩阵。',
  outputs: [
    { key: 'position', label: '模型位置', type: 'color' },
    { key: 'scale', label: '模型缩放', type: 'color' },
    { key: 'direction', label: '模型朝向', type: 'color' },
    { key: 'viewPosition', label: '观察位置', type: 'color' },
    { key: 'radius', label: '包围半径', type: 'scalar' },
    { key: 'worldMatrix', label: '世界矩阵', type: 'mat4' },
    { key: 'worldMatrixInverse', label: '世界逆矩阵', type: 'mat4' },
    { key: 'viewMatrix', label: '模型视图矩阵', type: 'mat4' },
    { key: 'normalMatrix', label: '法线矩阵', type: 'mat3' },
  ],
  previewType: 'color',
  spatial: true,
  compile({ ops }) {
    return lazySplitOutput('position', {
      position: () => ops.let(ops.uniform('builtin:uni:modelPosition', 'color')),
      scale: () => ops.let(ops.uniform('builtin:uni:modelScale', 'color')),
      direction: () => ops.let(ops.uniform('builtin:uni:modelDirection', 'color')),
      viewPosition: () => ops.let(ops.uniform('builtin:uni:modelViewPosition', 'color')),
      radius: () => ops.let(ops.uniform('builtin:uni:modelRadius', 'scalar')),
      worldMatrix: () => ops.let(ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')),
      worldMatrixInverse: () => ops.let(ops.uniform('builtin:uni:modelWorldMatrixInverse', 'mat4')),
      viewMatrix: () => ops.let(ops.uniform('builtin:uni:modelViewMatrix', 'mat4')),
      normalMatrix: () => ops.let(ops.uniform('builtin:uni:modelNormalMatrix', 'mat3')),
    })
  },
})
