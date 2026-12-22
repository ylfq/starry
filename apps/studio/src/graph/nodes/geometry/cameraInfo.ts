/**
 * 相机参数聚合便捷节点（`cameraInfo`）。
 * 统一聚合所有相机相关数据（位置、世界/观察视线方向、近远裁剪面及视图/投影/世界/法线矩阵），
 * 底层相机参数 100% 直接复用内置 `Uniform`（`builtin:uni:camera*`）单一数据源。
 */

import { splitOutput } from '../../compile/ShaderOperations'
import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 输出相机位置、视线方向、近远裁剪面与视图/投影矩阵的多端口几何上下文节点。 */
export const cameraInfoNode: NodeDefinition = defineNode({
  kind: 'cameraInfo',
  label: '相机参数',
  en: 'Camera',
  color: '#739fd1',
  description:
    '聚合当前渲染相机的世界位置、世界/观察空间视线方向、近/远裁剪面及视图矩阵、投影矩阵、逆投影矩阵、世界矩阵与法线矩阵（底层直接复用内置 Uniform 数据源）。',
  outputs: [
    { key: 'position', label: '相机位置', type: 'color' },
    { key: 'viewDir', label: '视线方向', type: 'color' },
    { key: 'viewDirView', label: '观察视线', type: 'color' },
    { key: 'near', label: '近裁剪面', type: 'scalar' },
    { key: 'far', label: '远裁剪面', type: 'scalar' },
    { key: 'viewMatrix', label: '视图矩阵', type: 'mat4' },
    { key: 'projectionMatrix', label: '投影矩阵', type: 'mat4' },
    { key: 'projectionInverse', label: '投影逆矩阵', type: 'mat4' },
    { key: 'worldMatrix', label: '相机世界矩阵', type: 'mat4' },
    { key: 'normalMatrix', label: '相机法线矩阵', type: 'mat3' },
  ],
  previewType: 'color',
  spatial: true,
  compile({ ops }) {
    const position = ops.let(ops.uniform('builtin:uni:cameraPosition', 'color'))
    const viewDir = ops.let(ops.normalize(ops.sub(position, ops.builtin('positionWorld'))))
    const viewDirView = ops.let(ops.builtin('viewDirectionView'))
    const near = ops.let(ops.uniform('builtin:uni:cameraNear', 'scalar'))
    const far = ops.let(ops.uniform('builtin:uni:cameraFar', 'scalar'))
    const viewMatrix = ops.let(ops.uniform('builtin:uni:cameraViewMatrix', 'mat4'))
    const projectionMatrix = ops.let(ops.uniform('builtin:uni:cameraProjectionMatrix', 'mat4'))
    const projectionInverse = ops.let(ops.uniform('builtin:uni:cameraProjectionMatrixInverse', 'mat4'))
    const worldMatrix = ops.let(ops.uniform('builtin:uni:cameraWorldMatrix', 'mat4'))
    const normalMatrix = ops.let(ops.uniform('builtin:uni:cameraNormalMatrix', 'mat3'))
    return splitOutput(viewDir, {
      position,
      viewDir,
      viewDirView,
      near,
      far,
      viewMatrix,
      projectionMatrix,
      projectionInverse,
      worldMatrix,
      normalMatrix,
    })
  },
})
