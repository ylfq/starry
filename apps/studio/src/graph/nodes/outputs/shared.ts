/**
 * 材质渲染终点节点（`materialOutput` / `mrtOutput`）共享的管线与顶点置换参数和端口构造辅助函数。
 */

import type { InputPort } from '../../GraphTypes'
import { booleanParam, enumParam, rangeParam, type ParamSpec } from '../../ParamSpecs'

/** 常规与 MRT 材质输出共享的透明、裁剪与顶点置换输入端口。 */
export function makeMaterialCommonTailInputs(opacityDescription: string): InputPort[] {
  return [
    {
      key: 'opacity',
      label: '不透明度',
      type: 'scalar',
      section: '渲染管线',
      description: opacityDescription,
    },
    {
      key: 'displacement',
      label: '顶点置换',
      type: 'scalar',
      section: '顶点几何置换',
      description: '在顶点着色器阶段沿网格局部法线推移三维顶点位置',
    },
  ]
}

/** 常规与 MRT 材质输出共享的渲染管线参数组（透明模式、渲染面、色调映射、线框、不透明度与裁剪阈值）。 */
export function makeMaterialPipelineParams(toneMappedDescription: string): ParamSpec[] {
  return [
    enumParam(
      'alphaMode',
      '透明模式',
      'opaque',
      [
        { value: 'opaque', label: '不透明' },
        { value: 'mask', label: '裁剪' },
        { value: 'blend', label: '混合' },
      ],
      { section: '渲染管线', control: 'segmented', inline: true, description: '控制片元 Alpha 裁剪（AlphaTest）或半透明混合' },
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
      { section: '渲染管线', control: 'segmented', inline: true },
    ),
    booleanParam('toneMapped', 'HDR 色调映射', true, {
      section: '渲染管线',
      description: toneMappedDescription,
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
  ]
}

/** 常规与 MRT 材质输出共享的顶点几何置换参数组。 */
export const MATERIAL_DISPLACEMENT_PARAMS: readonly ParamSpec[] = [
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
