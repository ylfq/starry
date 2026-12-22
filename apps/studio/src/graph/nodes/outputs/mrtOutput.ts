/**
 * 专用多渲染目标材质渲染输出节点（`mrtOutput`）。
 * 上游材质着色节点计算并输出颜色后连入本节点的 `color`（Target 0）端口方可渲染主画面，
 * 同时支持 `mrt1` / `mrt2` / `mrt3` 三路附加渲染目标（G-Buffer / AOV），可在视窗单目标或 2×2 四宫格实时检视并导出贴图包。
 */

import type { InputPort, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam, type ParamSpec } from '../../ParamSpecs'
import {
  MATERIAL_DISPLACEMENT_PARAMS,
  makeMaterialCommonTailInputs,
  makeMaterialPipelineParams,
} from './shared'

const mrtInputs: InputPort[] = [
  {
    key: 'color',
    label: '主颜色 · Target 0',
    type: 'color',
    section: '多渲染目标 (MRT)',
    description: '主材质渲染输出（Target 0）；需将材质节点输出的颜色连接至此端口方可渲染画面',
  },
  {
    key: 'mrt1',
    label: 'MRT 1 · 附件 1',
    type: 'color',
    section: '多渲染目标 (MRT)',
    description: '附加渲染目标 1（如世界/切线法线、ORM 打包通道或反照率 AOV）',
  },
  {
    key: 'mrt2',
    label: 'MRT 2 · 附件 2',
    type: 'color',
    section: '多渲染目标 (MRT)',
    description: '附加渲染目标 2（如自发光掩码、粗糙度或漫反射分量 AOV）',
  },
  {
    key: 'mrt3',
    label: 'MRT 3 · 附件 3',
    type: 'color',
    section: '多渲染目标 (MRT)',
    description: '附加渲染目标 3（如环境遮蔽、菲涅尔遮罩或高度深度通道）',
  },
  ...makeMaterialCommonTailInputs('在「裁剪」或「混合」透明模式下控制主渲染目标 Alpha'),
]

const MRT_SPACE_OPTIONS = [
  { value: 'linear', label: '原始数据 [0,1]' },
  { value: 'srgb', label: '线性 HDR→sRGB' },
] as const

const mrtParams: ParamSpec[] = [
  ...makeMaterialPipelineParams('对 Target 0 主颜色执行 Neutral HDR 色调映射；直出已编码 sRGB 色彩时可关闭'),
  enumParam('mrt1Space', 'MRT 1 编码空间', 'linear', [...MRT_SPACE_OPTIONS], {
    section: '多渲染目标 (MRT)',
    segmented: true,
    description: '法线/粗糙度/遮罩/渐变色等 [0,1] 通道选「原始数据」；第二材质光照输出选「线性 HDR→sRGB」',
  }),
  enumParam('mrt2Space', 'MRT 2 编码空间', 'linear', [...MRT_SPACE_OPTIONS], {
    section: '多渲染目标 (MRT)',
    segmented: true,
  }),
  enumParam('mrt3Space', 'MRT 3 编码空间', 'linear', [...MRT_SPACE_OPTIONS], {
    section: '多渲染目标 (MRT)',
    segmented: true,
  }),
  ...MATERIAL_DISPLACEMENT_PARAMS,
]

const MRT_TYPE_SCHEME = [
  '(' +
    [
      'color: f32 | vec<3, f32>',
      'mrt1: f32 | vec<3, f32>',
      'mrt2: f32 | vec<3, f32>',
      'mrt3: f32 | vec<3, f32>',
      'opacity: f32',
      'displacement: f32',
    ].join(', ') +
    '): void',
] as const

/** 四路多渲染目标（MRT / G-Buffer）片元输出终点节点（支持独立线性/sRGB 编码与同屏四宫格预览）。 */
export const mrtOutputNode: NodeDefinition = defineNode({
  kind: 'mrtOutput',
  label: 'MRT 材质输出',
  en: 'MRT Output',
  color: '#7ec4a8',
  description: '专用多渲染目标（MRT）材质渲染终点节点；上游材质节点的颜色输出连接至「主颜色」端口后渲染输出，并支持 3 路附加 MRT 通道。',
  types: MRT_TYPE_SCHEME,
  inputs: mrtInputs,
  params: mrtParams,
  output: null,
  previewType: 'color',
  wrapOutput: true,
  compile({ ops, inputs }) {
    return inputs.color('color', ops.zero('color'))
  },
})
