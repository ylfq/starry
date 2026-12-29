/**
 * 独立的顶点着色器阶段输出节点（`vertexOutput`）。
 * 与片元终点节点（`materialOutput` / `mrtOutput`）并存并联合编译：
 * `clipPosition` 唯一对接 WGSL `@builtin(position) vec4<f32>`（Three.js `material.vertexNode`），直接输出顶点齐次裁剪空间坐标。
 */

import type { InputPort, NodeDefinition } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam, type ParamSpec } from '../../ParamSpecs'

const vertexOutputInputs: InputPort[] = [
  {
    key: 'clipPosition',
    label: '裁剪空间顶点',
    type: 'vec4',
    section: '裁剪空间管线',
    description: '对应 WGSL @builtin(position) vec4<f32>（Three.js material.vertexNode）：直接输出自定义齐次裁剪空间顶点坐标',
  },
]

const vertexOutputParams: ParamSpec[] = [
  enumParam(
    'normalMode',
    '变形法线同步',
    'smooth',
    [
      { value: 'smooth', label: '平滑重算' },
      { value: 'flat', label: '切面偏导' },
      { value: 'keep', label: '保持原法线' },
    ],
    {
      section: '裁剪空间管线',
      control: 'segmented',
      inlineStyle: 'select',
      inline: true,
      description:
        '裁剪空间顶点变形后自动同步更新片元光照法线：「平滑重算」经顶点切平面微差分逆投影精确求解平滑曲面法线；「切面偏导」按变形后片元偏导求折面法线；「保持原法线」不更新法线',
    },
  ),
]

/** 顶点阶段输出终点节点（驱动三维顶点位置置换、自定义法线或直接输出裁剪空间坐标）。 */
export const vertexOutputNode: NodeDefinition = defineNode({
  kind: 'vertexOutput',
  label: '顶点输出',
  en: 'Vertex Output',
  color: '#6bb8d9',
  description:
    '独立顶点着色器输出终点节点；接收 vec4 齐次裁剪空间顶点坐标（@builtin(position) / material.vertexNode），支持变形法线自动同步并与片元输出节点联合编译。',
  types: ['(clipPosition: vec<4, f32>): void'],
  inputs: vertexOutputInputs,
  params: vertexOutputParams,
  output: null,
  previewType: 'color',
  wrapOutput: true,
  compile({ ops }) {
    return ops.zero('color')
  },
})
