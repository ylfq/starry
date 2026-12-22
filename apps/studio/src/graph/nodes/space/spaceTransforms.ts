/**
 * 5 个三维空间坐标/法线/方向变换节点（Local / World / View 互转）。
 * 所有模型与相机变换矩阵均直接复用内置 Uniform 数据源。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import {
  readSpaceMode,
  SPACE_MODE_OPTIONS,
  transformDirection4,
  transformPoint4,
  transformUpper3Transpose,
} from './helpers'

/** 本地空间到世界空间的坐标点/法线/方向变换节点。 */
export const localToWorldNode: NodeDefinition = defineNode({
  kind: 'localToWorld',
  label: '坐标本地转世界',
  en: 'Local → World',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将模型本地空间的三维坐标点、法线或方向向量转换至世界空间（底层直接复用内置 Uniform modelWorldMatrix / modelNormalMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '本地向量',
      type: 'color',
      description: '待转换的本地空间坐标/向量；未连线时默认取网格本地位置或本地法线',
    },
  ],
  output: 'color',
  outputLabel: '世界向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
      description: '坐标点受平移/旋转/缩放影响；法线使用逆转置法线矩阵并归一化；方向仅受旋转与缩放影响',
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nLocal = inputs.input('coord', ops.builtin('normalLocal'))
      const normalMat = ops.uniform('builtin:uni:modelNormalMatrix', 'mat3')
      return ops.normalize(ops.mul(normalMat, nLocal))
    }
    const worldMat = ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')
    if (mode === 'direction') {
      const dirLocal = inputs.input('coord', ops.builtin('normalLocal'))
      return transformDirection4(ops, worldMat, dirLocal)
    }
    const posLocal = inputs.input('coord', ops.builtin('positionLocal'))
    return transformPoint4(ops, worldMat, posLocal)
  },
})

/** 世界空间到本地空间的坐标点/法线/方向逆变换节点。 */
export const worldToLocalNode: NodeDefinition = defineNode({
  kind: 'worldToLocal',
  label: '坐标世界转本地',
  en: 'World → Local',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将世界空间的三维坐标点、法线或方向向量反变换回模型本地空间（底层直接复用内置 Uniform modelWorldMatrixInverse / modelWorldMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '世界向量',
      type: 'color',
      description: '待转换的世界空间坐标/向量；未连线时默认取世界位置或世界法线',
    },
  ],
  output: 'color',
  outputLabel: '本地向量',
  params: [
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      segmented: true,
      description: '坐标点含逆平移；法线通过世界矩阵转置精确还原非均匀缩放法线；方向不含平移',
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nWorld = inputs.input('coord', ops.builtin('normalWorld'))
      const worldMat = ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')
      return ops.normalize(transformUpper3Transpose(ops, worldMat, nWorld))
    }
    const invWorldMat = ops.uniform('builtin:uni:modelWorldMatrixInverse', 'mat4')
    if (mode === 'direction') {
      const dirWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return transformDirection4(ops, invWorldMat, dirWorld)
    }
    const posWorld = inputs.input('coord', ops.builtin('positionWorld'))
    return transformPoint4(ops, invWorldMat, posWorld)
  },
})

/** 本地空间到相机观察（View）空间的坐标点/法线/方向变换节点。 */
export const localToViewNode: NodeDefinition = defineNode({
  kind: 'localToView',
  label: '坐标本地转观察',
  en: 'Local → View',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将模型本地空间的坐标点、法线或方向向量转换至相机观察（View）空间（底层直接复用内置 Uniform modelViewMatrix / cameraViewMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '本地向量',
      type: 'color',
      description: '待转换的本地空间坐标/向量；未连线时默认取网格本地位置或本地法线',
    },
  ],
  output: 'color',
  outputLabel: '观察向量',
  params: [enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, { segmented: true })],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    if (mode === 'normal') {
      const nLocal = inputs.input('coord', ops.builtin('normalLocal'))
      const worldN = ops.mul(ops.uniform('builtin:uni:modelNormalMatrix', 'mat3'), nLocal)
      const viewMat = ops.uniform('builtin:uni:cameraViewMatrix', 'mat4')
      return ops.normalize(transformDirection4(ops, viewMat, worldN))
    }
    const mvMat = ops.uniform('builtin:uni:modelViewMatrix', 'mat4')
    if (mode === 'direction') {
      const dirLocal = inputs.input('coord', ops.builtin('normalLocal'))
      return transformDirection4(ops, mvMat, dirLocal)
    }
    const posLocal = inputs.input('coord', ops.builtin('positionLocal'))
    return transformPoint4(ops, mvMat, posLocal)
  },
})

/** 世界空间到相机观察（View）空间的坐标点/法线/方向变换节点。 */
export const worldToViewNode: NodeDefinition = defineNode({
  kind: 'worldToView',
  label: '坐标世界转观察',
  en: 'World → View',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将世界空间的坐标点、法线或方向向量转换至相机观察（View）空间（底层直接复用内置 Uniform cameraViewMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '世界向量',
      type: 'color',
      description: '待转换的世界空间坐标/向量；未连线时默认取世界位置或世界法线',
    },
  ],
  output: 'color',
  outputLabel: '观察向量',
  params: [enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, { segmented: true })],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    const viewMat = ops.uniform('builtin:uni:cameraViewMatrix', 'mat4')
    if (mode === 'normal') {
      const nWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return ops.normalize(transformDirection4(ops, viewMat, nWorld))
    }
    if (mode === 'direction') {
      const dirWorld = inputs.input('coord', ops.builtin('normalWorld'))
      return transformDirection4(ops, viewMat, dirWorld)
    }
    const posWorld = inputs.input('coord', ops.builtin('positionWorld'))
    return transformPoint4(ops, viewMat, posWorld)
  },
})

/** 相机观察（View）空间到世界空间的坐标点/法线/方向变换节点。 */
export const viewToWorldNode: NodeDefinition = defineNode({
  kind: 'viewToWorld',
  label: '坐标观察转世界',
  en: 'View → World',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '将相机观察（View）空间的坐标点、法线或方向向量转换至世界空间（底层直接复用内置 Uniform cameraWorldMatrix）。',
  inputs: [
    {
      key: 'coord',
      label: '观察向量',
      type: 'color',
      description: '待转换的相机观察空间坐标或方向向量',
    },
  ],
  output: 'color',
  outputLabel: '世界向量',
  params: [enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, { segmented: true })],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const mode = readSpaceMode(node.params.mode)
    const camWorldMat = ops.uniform('builtin:uni:cameraWorldMatrix', 'mat4')
    const v = inputs.input('coord', mode === 'point' ? ops.zero('color') : ops.vec('color', ops.n(0), ops.n(0), ops.n(1)))
    if (mode === 'normal') return ops.normalize(transformDirection4(ops, camWorldMat, v))
    if (mode === 'direction') return transformDirection4(ops, camWorldMat, v)
    return transformPoint4(ops, camWorldMat, v)
  },
})
