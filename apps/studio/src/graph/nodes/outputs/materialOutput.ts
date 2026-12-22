/**
 * 常规单目标三维材质渲染输出节点（`materialOutput`）。
 * 仅接收单一 `color` 材质颜色输入（及可选的不透明度、顶点法线置换），连接上游材质节点的「颜色」输出后渲染；
 * 渲染与导出的 Three.js TSL 代码不挂载 `material.mrtNode`，可在任意普通渲染器与离屏 `RenderTarget` 中安全使用。
 */

import type { InputPort, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import type { ParamSpec } from '../../ParamSpecs'
import {
  MATERIAL_DISPLACEMENT_PARAMS,
  makeMaterialCommonTailInputs,
  makeMaterialPipelineParams,
} from './shared'

const materialOutputInputs: InputPort[] = [
  {
    key: 'color',
    label: '颜色',
    type: 'color',
    section: '材质输出',
    description: '常规单目标材质渲染颜色输入；需将上游材质节点的「颜色」输出连接至此端口方可渲染画面',
  },
  ...makeMaterialCommonTailInputs('在「裁剪」或「混合」透明模式下控制片元 Alpha'),
]

const materialOutputParams: ParamSpec[] = [
  ...makeMaterialPipelineParams('对输入的线性 HDR 材质光照颜色执行 Neutral 色调映射；直出已编码 sRGB 色彩时可关闭'),
  ...MATERIAL_DISPLACEMENT_PARAMS,
]

/** 单目标材质片元输出终点节点（接收材质颜色与不透明度并驱动主画布渲染）。 */
export const materialOutputNode: NodeDefinition = defineNode({
  kind: 'materialOutput',
  label: '材质输出',
  en: 'PBR Output',
  color: '#72bfa1',
  description:
    '常规单目标材质渲染终点节点；仅包含单一颜色渲染输出（不含 MRT 多附件约束），上游材质节点颜色连入后渲染，导出的材质可直接用于任意普通渲染器。',
  types: ['(color: f32 | vec<3, f32>, opacity: f32, displacement: f32): void'],
  inputs: materialOutputInputs,
  params: materialOutputParams,
  output: null,
  previewType: 'color',
  wrapOutput: true,
  compile({ ops, inputs }) {
    return inputs.color('color', ops.zero('color'))
  },
})
