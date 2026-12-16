/**
 * 常规单目标三维材质渲染输出节点（`materialOutput`）。
 * 与 `output`（2D 纹理输出）和 `mrtOutput`（多渲染目标材质输出）彼此完全独立：
 * - 仅接收单一 `color` 材质颜色输入（及可选的不透明度、顶点法线置换），连接上游材质节点的「颜色」输出后渲染；
 * - 渲染与导出的 Three.js TSL 代码不挂载 `material.mrtNode`，可在任意未配置 MRT 的普通渲染器与离屏 `RenderTarget` 中安全使用，绝无附件数量不匹配问题。
 */

import type { InputPort, NodeDefinition } from '../GraphTypes'
import { defineNode } from '../NodeDefinitionFactory'
import { booleanParam, enumParam, rangeParam, type ParamSpec } from '../ParamSpecs'

const materialOutputInputs: InputPort[] = [
  {
    key: 'color',
    label: '颜色',
    type: 'color',
    section: '材质输出',
    description: '常规单目标材质渲染颜色输入；需将上游材质节点的「颜色」输出连接至此端口方可渲染画面',
  },
  {
    key: 'opacity',
    label: '不透明度',
    type: 'scalar',
    section: '渲染管线',
    description: '在「裁剪」或「混合」透明模式下控制片元 Alpha',
  },
  {
    key: 'displacement',
    label: '顶点置换',
    type: 'scalar',
    section: '顶点几何置换',
    description: '在顶点着色器阶段沿网格局部法线推移三维顶点位置',
  },
]

const materialOutputParams: ParamSpec[] = [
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
    description: '对输入的线性 HDR 材质光照颜色执行 Neutral 色调映射；直出已编码 sRGB 色彩时可关闭',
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

export const materialOutputNode: NodeDefinition = defineNode({
  kind: 'materialOutput',
  label: '材质输出',
  en: 'Material Output',
  group: '输出',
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
