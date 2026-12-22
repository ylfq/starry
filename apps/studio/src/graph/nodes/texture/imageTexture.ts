/** 「图像贴图（Image Texture）」内置与本地上传位图采样节点定义。 */

import { splitOutput, type TextureColorSpace, type TextureWrapMode } from '../../compile/ShaderOperations'
import { defineNode } from '../../NodeDefinitionFactory'
import { assetParam, booleanParam, enumParam } from '../../ParamSpecs'
import type { NodeDefinition } from '../../GraphTypes'

/** 采样内置测试纹理或 IndexedDB 托管位图资产并输出 RGB 颜色与 Alpha 通道的节点。 */
export const imageTextureNode: NodeDefinition = defineNode({
  kind: 'imageTexture',
  label: '图像贴图',
  en: 'Texture 2D',
  color: '#d4956a',
  description: '采样内置测试纹理或本地上传的位图资产，可与任意程序化噪声和数学节点自由混编。',
  defaultPreview: true,
  spatial: true,
  previewType: 'color',
  inputs: [{ key: 'coord', label: 'UV 坐标', type: 'uv' }],
  outputs: [
    { key: 'color', label: '颜色', type: 'color' },
    { key: 'alpha', label: 'Alpha', type: 'scalar' },
  ],
  params: [
    assetParam('asset', '图像资源', 'builtin:checker', {
      description: '选择内置测试纹理或上传本地 PNG / JPG / WebP 贴图（随项目文档一并保存）',
    }),
    enumParam(
      'colorSpace',
      '色彩空间',
      'srgb',
      [
        { value: 'srgb', label: 'sRGB 颜色' },
        { value: 'linear', label: 'Linear 数据' },
      ],
      { segmented: true, description: '基础色/自发光贴图选 sRGB；法线/粗糙度/金属度/高度图选 Linear' },
    ),
    enumParam(
      'wrap',
      '边缘包裹',
      'repeat',
      [
        { value: 'repeat', label: '重复' },
        { value: 'mirror', label: '镜像' },
        { value: 'clamp', label: '拉伸' },
      ],
      { segmented: true },
    ),
    booleanParam('triplanar', '三平面无接缝投射', false, {
      description: '启用后直接按世界坐标与世界法线做三轴投影混合，无需依赖网格 UV',
    }),
  ],
  compile({ node, uv, ops, inputs }) {
    const assetId = typeof node.params.asset === 'string' ? node.params.asset : 'builtin:checker'
    const colorSpace: TextureColorSpace = node.params.colorSpace === 'linear' ? 'linear' : 'srgb'
    const wrapRaw = node.params.wrap
    const wrap: TextureWrapMode = wrapRaw === 'clamp' || wrapRaw === 'mirror' ? wrapRaw : 'repeat'
    const triplanar = Boolean(node.params.triplanar)
    const coord = inputs.input('coord', uv)
    const sampled = ops.sampleTexture(assetId, coord, { colorSpace, wrap, triplanar })
    return splitOutput(sampled.color, { color: sampled.color, alpha: sampled.alpha })
  },
})
