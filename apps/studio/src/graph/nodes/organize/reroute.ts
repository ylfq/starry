/**
 * 「中继点（Reroute）」透明多态直通节点定义。
 * 覆盖全部 19 种 WGSL 标量、向量、方阵及 4 种 WebGPU 纹理句柄类型，前向跟随上游类型，编译时恒等透传不产生额外中间变量。
 */

import type { NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'

/** 全类型透明中继节点（无参数、无预览、无数值读数，支持扇出，适用于着色器与自定义节点子图）。 */
export const rerouteNode: NodeDefinition = defineNode({
  kind: 'reroute',
  label: '中继点',
  en: 'Reroute',
  group: '组织',
  color: '#94a3b8',
  icon: 'reroute',
  description:
    '用于整理连线走向与一分多扇出的透明中继点；自动跟随上游类型（含 2D / 立方体 / 3D / 2D 数组纹理句柄），编译与导出零开销。Alt + 单击连线可快捷插入。',
  types: [
    '<N extends GenDim, T>(in: gen<N, T>): gen<N, T>',
    '<N>(in: mat<N>): mat<N>',
    '(in: texture2d): texture2d',
    '(in: textureCube): textureCube',
    '(in: texture3d): texture3d',
    '(in: texture2dArray): texture2dArray',
  ],
  overloadable: true,
  signatureSelectable: false,
  wrapOutput: false,
  readout: false,
  defaultPreview: false,
  monomorph: ({ inputs, outputs }) => {
    const portType = outputs[0]?.type ?? inputs[0]?.type ?? 'scalar'
    return {
      inputs: [{ key: 'in', label: '输入', type: portType }],
      output: portType,
      outputLabel: '输出',
      params: [],
      compile: ({ inputs: nodeInputs, ops }) =>
        nodeInputs.connected('in') ? nodeInputs.input('in', ops.zero(portType)) : ops.zero(portType),
    }
  },
  library: {
    name: '中继点',
    group: '组织',
    search: ['中继', '中继点', '整理', '拐点', '扇出', 'reroute', 'knot', 'dot', 'relay', 'organize'],
  },
  compile: ({ inputs, signature, ops }) => {
    const portType = signature.output ?? 'scalar'
    return inputs.connected('in') ? inputs.input('in', ops.zero(portType)) : ops.zero(portType)
  },
})
