/**
 * 独立的顶点着色器阶段输出节点（`vertexOutput`）。
 * 与片元终点节点（`materialOutput` / `mrtOutput` / `output`）并存并联合编译：
 * - `position`：对接 Three.js `material.positionNode`（支持在原始 `positionLocal` 上叠加偏移或直接覆写局部顶点坐标）；
 * - `normal`：覆写变形后的局部顶点法线，经 `transformNormalToView` 变换并在顶点→片元间插值供全部光照与反射使用；
 * - `displacement`：沿顶点法线方向按标量高度场推移顶点；
 * - `clipPosition`：对接 Three.js `material.vertexNode`（`@builtin(position)` `vec4<f32>`），支持完全接管裁剪空间 MVP 投影。
 */

import type { InputPort, NodeDefinition } from '../GraphTypes'
import { defineNode } from '../NodeDefinitionFactory'
import { enumParam, rangeParam, type ParamSpec } from '../ParamSpecs'

const vertexOutputInputs: InputPort[] = [
  {
    key: 'position',
    label: '局部位置 / 偏移',
    type: 'color',
    section: '局部顶点变换',
    description: '对应 Three.js material.positionNode：按「位置作用方式」叠加局部顶点偏移或直接覆写局部空间顶点坐标',
  },
  {
    key: 'normal',
    label: '顶点法线覆写',
    type: 'color',
    section: '局部顶点变换',
    description: '覆写变形后的局部空间顶点法线向量，自动变换至观察/世界空间供片元光照与环境反射使用',
  },
  {
    key: 'displacement',
    label: '法线高度置换',
    type: 'scalar',
    section: '法线标量置换',
    description: '沿顶点法线方向按标量高度推移三维顶点位置（可与局部位置偏移叠加生效）',
  },
  {
    key: 'clipPosition',
    label: '裁剪空间顶点',
    type: 'vec4',
    section: '裁剪空间管线',
    description: '对应 Three.js material.vertexNode（@builtin(position) vec4<f32>）：直接输出自定义 MVP 裁剪空间顶点坐标',
  },
]

const vertexOutputParams: ParamSpec[] = [
  enumParam(
    'positionMode',
    '位置作用方式',
    'offset',
    [
      { value: 'offset', label: '叠加偏移 Offset' },
      { value: 'replace', label: '直接覆写 Replace' },
    ],
    {
      section: '局部顶点变换',
      segmented: true,
      description: '「叠加偏移」在原始 positionLocal 上相加；「直接覆写」将 positionLocal 直接替换为输入坐标',
    },
  ),
  rangeParam('displacementScale', '顶点置换幅度', 0.15, -2, 2, 0.01, {
    section: '法线标量置换',
    port: false,
    softRange: true,
    description: '连接「法线高度置换」端口后沿局部法线推移的幅度',
  }),
  rangeParam('displacementMidlevel', '置换中位基准', 0.5, 0, 1, 0.01, {
    section: '法线标量置换',
    port: false,
    description: '等于该基准值的高度不产生法线位移',
  }),
]

export const vertexOutputNode: NodeDefinition = defineNode({
  kind: 'vertexOutput',
  label: '顶点输出',
  en: 'Vertex Output',
  group: '输出',
  color: '#6bb8d9',
  description:
    '独立顶点着色器输出终点节点；集中管理局部顶点偏移/覆写（positionNode）、变形法线覆写、标量法线置换与自定义裁剪空间顶点（vertexNode），与材质输出节点联合编译。',
  types: ['(position: f32 | vec<3, f32>, normal: vec<3, f32>, displacement: f32, clipPosition: vec<4, f32>): void'],
  inputs: vertexOutputInputs,
  params: vertexOutputParams,
  output: null,
  previewType: 'color',
  wrapOutput: true,
  compile({ ops }) {
    return ops.zero('color')
  },
})
