/**
 * 统一三维空间坐标/法线/方向变换节点（`spaceTransform`）。
 * 支持本地（Local）、世界（World）与观察（View）三大坐标系任意两两互转（含全 9 种组合与三种向量语义），
 * 所有模型与相机变换矩阵均 100% 复用内置 `Uniform`（`builtin:uni:*`）单一数据源。
 */

import type { EnumOption, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam } from '../../ParamSpecs'
import {
  readSpaceMode,
  SPACE_MODE_OPTIONS,
  transformDirection4,
  transformPoint4,
  transformUpper3Transpose,
} from './helpers'

type CoordSpace = 'local' | 'world' | 'view'

const COORD_SPACE_OPTIONS: readonly EnumOption[] = [
  { value: 'local', label: '本地' },
  { value: 'world', label: '世界' },
  { value: 'view', label: '观察' },
]

function readCoordSpace(raw: unknown, fallback: CoordSpace): CoordSpace {
  return raw === 'local' || raw === 'world' || raw === 'view' ? raw : fallback
}

/** 本地 / 世界 / 观察三维坐标系互转节点（支持坐标点、法线与方向三种向量语义）。 */
export const spaceTransformNode: NodeDefinition = defineNode({
  kind: 'spaceTransform',
  label: '空间变换',
  en: 'Space Transform',
  color: '#68b89f',
  icon: 'spaceTransform',
  description:
    '在模型本地（Local）、世界（World）与相机观察（View）三种三维坐标系之间任意转换坐标点、法线或方向向量（底层直接复用模型与相机变换矩阵）。',
  inputs: [
    {
      key: 'coord',
      label: '空间向量',
      type: 'color',
      description: '待转换的三维坐标/法线/方向向量；未连线时按来源空间与向量语义取默认几何坐标或法线',
    },
  ],
  output: 'color',
  outputLabel: '变换向量',
  params: [
    enumParam('fromSpace', '来源空间', 'local', COORD_SPACE_OPTIONS, {
      control: 'segmented',
      inline: true,
      description: '输入三维向量所处的源坐标系（本地 / 世界 / 观察）',
    }),
    enumParam('toSpace', '目标空间', 'world', COORD_SPACE_OPTIONS, {
      control: 'segmented',
      inline: true,
      description: '转换后输出向量所处的目标坐标系（本地 / 世界 / 观察）',
    }),
    enumParam('mode', '向量语义', 'point', SPACE_MODE_OPTIONS, {
      control: 'segmented',
      inline: true,
      description: '坐标点受平移/旋转/缩放影响；法线使用逆转置法线矩阵并归一化；方向仅受旋转与缩放影响',
    }),
  ],
  spatial: connected => !connected.has('coord'),
  wrapOutput: true,
  compile({ node, ops, inputs }) {
    const from = readCoordSpace(node.params.fromSpace, 'local')
    const to = readCoordSpace(node.params.toSpace, 'world')
    const mode = readSpaceMode(node.params.mode)

    const fallback =
      from === 'local'
        ? mode === 'point'
          ? ops.builtin('positionLocal')
          : ops.builtin('normalLocal')
        : from === 'world'
          ? mode === 'point'
            ? ops.builtin('positionWorld')
            : ops.builtin('normalWorld')
          : mode === 'point'
            ? ops.zero('color')
            : ops.vec('color', ops.n(0), ops.n(0), ops.n(1))

    const v = inputs.input('coord', fallback)

    if (from === to) {
      return mode === 'normal' ? ops.normalize(v) : v
    }

    if (from === 'local' && to === 'world') {
      if (mode === 'normal') {
        return ops.normalize(ops.mul(ops.uniform('builtin:uni:modelNormalMatrix', 'mat3'), v))
      }
      const worldMat = ops.uniform('builtin:uni:modelWorldMatrix', 'mat4')
      return mode === 'direction' ? transformDirection4(ops, worldMat, v) : transformPoint4(ops, worldMat, v)
    }

    if (from === 'world' && to === 'local') {
      if (mode === 'normal') {
        return ops.normalize(transformUpper3Transpose(ops, ops.uniform('builtin:uni:modelWorldMatrix', 'mat4'), v))
      }
      const invWorldMat = ops.uniform('builtin:uni:modelWorldMatrixInverse', 'mat4')
      return mode === 'direction' ? transformDirection4(ops, invWorldMat, v) : transformPoint4(ops, invWorldMat, v)
    }

    if (from === 'local' && to === 'view') {
      if (mode === 'normal') {
        const worldN = ops.mul(ops.uniform('builtin:uni:modelNormalMatrix', 'mat3'), v)
        return ops.normalize(transformDirection4(ops, ops.uniform('builtin:uni:cameraViewMatrix', 'mat4'), worldN))
      }
      const mvMat = ops.uniform('builtin:uni:modelViewMatrix', 'mat4')
      return mode === 'direction' ? transformDirection4(ops, mvMat, v) : transformPoint4(ops, mvMat, v)
    }

    if (from === 'world' && to === 'view') {
      const viewMat = ops.uniform('builtin:uni:cameraViewMatrix', 'mat4')
      if (mode === 'normal') return ops.normalize(transformDirection4(ops, viewMat, v))
      return mode === 'direction' ? transformDirection4(ops, viewMat, v) : transformPoint4(ops, viewMat, v)
    }

    if (from === 'view' && to === 'world') {
      const camWorldMat = ops.uniform('builtin:uni:cameraWorldMatrix', 'mat4')
      if (mode === 'normal') return ops.normalize(transformDirection4(ops, camWorldMat, v))
      return mode === 'direction' ? transformDirection4(ops, camWorldMat, v) : transformPoint4(ops, camWorldMat, v)
    }

    // view -> local：经 cameraWorldMatrix 转至世界空间，再经 modelWorldMatrixInverse / (modelWorldMatrix^T) 转回本地空间
    const camWorldMat = ops.uniform('builtin:uni:cameraWorldMatrix', 'mat4')
    if (mode === 'normal') {
      const worldN = transformDirection4(ops, camWorldMat, v)
      return ops.normalize(transformUpper3Transpose(ops, ops.uniform('builtin:uni:modelWorldMatrix', 'mat4'), worldN))
    }
    const invWorldMat = ops.uniform('builtin:uni:modelWorldMatrixInverse', 'mat4')
    if (mode === 'direction') {
      const worldDir = transformDirection4(ops, camWorldMat, v)
      return transformDirection4(ops, invWorldMat, worldDir)
    }
    const worldPt = transformPoint4(ops, camWorldMat, v)
    return transformPoint4(ops, invWorldMat, worldPt)
  },
})
