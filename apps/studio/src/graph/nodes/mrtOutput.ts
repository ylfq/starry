/**
 * 专用多渲染目标材质渲染输出节点（`mrtOutput`）。
 * 与经典 2D 纹理输出 `output` 完全独立并存：
 * - 上游材质着色节点（基础 / 漫反射 / 高光 / 卡通 / 标准 / 物理）计算并输出颜色信息，必须连入本节点的 `color`（Target 0）端口方可渲染出材质；
 * - 同时支持 `mrt1` / `mrt2` / `mrt3` 三路附加渲染目标（G-Buffer / AOV），可在视窗单目标或 2×2 四宫格实时检视，并通过单遍 WebGPU MRT 多附件渲染导出贴图包。
 */

import type { InputPort, NodeDefinition } from '../GraphTypes'
import { defineNode } from '../NodeDefinitionFactory'
import { booleanParam, enumParam, rangeParam, type ParamSpec } from '../ParamSpecs'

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
  {
    key: 'opacity',
    label: '不透明度',
    type: 'scalar',
    section: '渲染管线',
    description: '在「裁剪」或「混合」透明模式下控制主渲染目标 Alpha',
  },
  {
    key: 'displacement',
    label: '顶点置换',
    type: 'scalar',
    section: '顶点几何置换',
    description: '在顶点着色器阶段沿网格局部法线推移三维顶点位置',
  },
]

const mrtParams: ParamSpec[] = [
  enumParam(
    'alphaMode',
    '透明模式',
    'opaque',
    [
      { value: 'opaque', label: '不透明' },
      { value: 'mask', label: '裁剪' },
      { value: 'blend', label: '混合' },
    ],
    { section: '渲染管线', segmented: true, description: '控制片元 Alpha 裁剪（AlphaTest）或半透明混合' },
  ),
  enumParam(
    'side',
    '渲染面',
    'front',
    [
      { value: 'front', label: '正面' },
      { value: 'double', label: '双面' },
      { value: 'back', label: '背面' },
    ],
    { section: '渲染管线', segmented: true },
  ),
  booleanParam('toneMapped', 'HDR 色调映射', true, {
    section: '渲染管线',
    description: '对 Target 0 主颜色执行 Neutral HDR 色调映射；直出已编码 sRGB 色彩时可关闭',
  }),
  booleanParam('wireframe', '线框拓扑显示', false, { section: '渲染管线' }),
  rangeParam('opacity', '不透明度', 1, 0, 1, 0.01, {
    section: '渲染管线',
    description: '在「裁剪」或「混合」透明模式下控制片元不透明度',
  }),
  rangeParam('alphaCutoff', '裁剪阈值', 0.5, 0, 1, 0.01, {
    section: '渲染管线',
    port: false,
    description: '透明模式设为「裁剪」时丢弃低于此阈值的片元',
  }),

  enumParam(
    'mrt1Space',
    'MRT 1 编码空间',
    'linear',
    [
      { value: 'linear', label: '原始数据 [0,1]' },
      { value: 'srgb', label: '线性 HDR→sRGB' },
    ],
    {
      section: '多渲染目标 (MRT)',
      segmented: true,
      description: '法线/粗糙度/遮罩/渐变色等 [0,1] 通道选「原始数据」；第二材质光照输出选「线性 HDR→sRGB」',
    },
  ),
  enumParam(
    'mrt2Space',
    'MRT 2 编码空间',
    'linear',
    [
      { value: 'linear', label: '原始数据 [0,1]' },
      { value: 'srgb', label: '线性 HDR→sRGB' },
    ],
    { section: '多渲染目标 (MRT)', segmented: true },
  ),
  enumParam(
    'mrt3Space',
    'MRT 3 编码空间',
    'linear',
    [
      { value: 'linear', label: '原始数据 [0,1]' },
      { value: 'srgb', label: '线性 HDR→sRGB' },
    ],
    { section: '多渲染目标 (MRT)', segmented: true },
  ),

  rangeParam('displacementScale', '顶点置换幅度', 0.15, -1, 1, 0.01, {
    section: '顶点几何置换',
    port: false,
    softRange: true,
    description: '连接「顶点置换」端口后沿网格局部法线推移的幅度',
  }),
  rangeParam('displacementMidlevel', '置换中位基准', 0.5, 0, 1, 0.01, {
    section: '顶点几何置换',
    port: false,
    description: '等于该基准值的高度不产生法线位移',
  }),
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

export const mrtOutputNode: NodeDefinition = defineNode({
  kind: 'mrtOutput',
  label: 'MRT 材质输出',
  en: 'MRT Material Output',
  group: '输出',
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
