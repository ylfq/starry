/**
 * 「纹理尺寸（Texture Size）」多态纹理维度查询节点定义。
 * 对应 WGSL `textureDimensions` / Three.js TSL `textureSize`，支持查询 2D / 立方体 / 3D 体纹理 / 2D 纹理数组在指定 Mip 层级的纹素宽高、深度与数组层数。
 */

import { lazySplitOutput } from '../../compile/ShaderOperations'
import { isTexturePortType, type NodeDefinition, type OutputPort, type TexturePortType } from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { rangeParam } from '../../ParamSpecs'

function outputsFor(texType: TexturePortType): OutputPort[] {
  if (texType === 'texture3d') {
    return [
      { key: 'size', label: '三维尺寸', type: 'uvec3', description: '指定 Mip 层级的 (width, height, depth) 体素尺寸' },
      { key: 'width', label: '宽度', type: 'uint', description: 'X 方向体素宽度' },
      { key: 'height', label: '高度', type: 'uint', description: 'Y 方向体素高度' },
      { key: 'depth', label: '深度', type: 'uint', description: 'Z 方向体素深度' },
    ]
  }
  if (texType === 'texture2dArray') {
    return [
      { key: 'size', label: '二维尺寸', type: 'uvec2', description: '指定 Mip 层级的单层 (width, height) 纹素尺寸' },
      { key: 'width', label: '宽度', type: 'uint', description: '单层纹素宽度' },
      { key: 'height', label: '高度', type: 'uint', description: '单层纹素高度' },
      { key: 'layers', label: '层数', type: 'uint', description: '纹理数组总层数' },
    ]
  }
  return [
    {
      key: 'size',
      label: texType === 'textureCube' ? '单面尺寸' : '二维尺寸',
      type: 'uvec2',
      description:
        texType === 'textureCube'
          ? '指定 Mip 层级单个立方体面的 (width, height) 纹素尺寸'
          : '指定 Mip 层级的 (width, height) 纹素尺寸',
    },
    { key: 'width', label: '宽度', type: 'uint', description: '纹素宽度' },
    { key: 'height', label: '高度', type: 'uint', description: '纹素高度' },
  ]
}

/** 查询任意纹理句柄在指定 Mip 层级下的纹素尺寸（以及 3D 深度 / 数组层数）的多态纯查询节点。 */
export const textureSizeNode: NodeDefinition = defineNode({
  kind: 'textureSize',
  label: '纹理尺寸',
  en: 'Texture Size',
  color: '#c9936d',
  icon: 'imageTexture',
  description:
    '查询输入纹理（2D / 立方体 / 3D / 2D 数组）在指定 Mip 层级的纹素像素尺寸（以及 3D 深度或数组层数），常配合整数纹素直读（load）与像素对齐滤波使用。',
  types: [
    '(texture: texture2d, lod: i32): (size: vec2<u32>, width: u32, height: u32)',
    '(texture: textureCube, lod: i32): (size: vec2<u32>, width: u32, height: u32)',
    '(texture: texture3d, lod: i32): (size: vec3<u32>, width: u32, height: u32, depth: u32)',
    '(texture: texture2dArray, lod: i32): (size: vec2<u32>, width: u32, height: u32, layers: u32)',
  ],
  idStyle: 'pivot',
  preferredFirst: 'texture2d',
  overloadable: true,
  signatureSelectable: true,
  defaultPreview: false,
  monomorph({ inputs: sigInputs }) {
    const rawTexType = sigInputs[0]?.type
    const texType: TexturePortType = isTexturePortType(rawTexType) ? rawTexType : 'texture2d'
    return {
      inputs: [
        {
          key: 'texture',
          label: '纹理',
          type: texType,
          description: '待查询尺寸的纹理句柄',
        },
      ],
      outputs: outputsFor(texType),
      params: [
        rangeParam('lod', 'Mip 层级', 0, 0, 12, 1, {
          valueType: 'int',
          softRange: true,
          description: '查询的目标 Mip 层级（0 为基础分辨率）',
        }),
      ],
      previewType: texType === 'texture3d' ? 'uvec3' : 'uvec2',
      compile({ ops, inputs }) {
        const tex = inputs.input('texture', ops.zero(texType))
        const lod = inputs.typed('lod', 'int', [0])
        let queried: ReturnType<typeof ops.textureSize> | null = null
        const get = () => (queried ??= ops.textureSize(tex, texType, lod))
        if (texType === 'texture3d') {
          return lazySplitOutput('size', {
            size: () => get().size,
            width: () => get().width,
            height: () => get().height,
            depth: () => get().depth ?? ops.scalar('uint', 1),
          })
        }
        if (texType === 'texture2dArray') {
          return lazySplitOutput('size', {
            size: () => get().size,
            width: () => get().width,
            height: () => get().height,
            layers: () => get().layers ?? ops.scalar('uint', 1),
          })
        }
        return lazySplitOutput('size', {
          size: () => get().size,
          width: () => get().width,
          height: () => get().height,
        })
      },
    }
  },
  compile({ ops, inputs }) {
    const tex = inputs.input('texture', ops.zero('texture2d'))
    const lod = inputs.typed('lod', 'int', [0])
    const res = ops.textureSize(tex, 'texture2d', lod)
    return lazySplitOutput('size', {
      size: () => res.size,
      width: () => res.width,
      height: () => res.height,
    })
  },
  library: {
    name: '纹理尺寸',
    group: '纹理与法线',
    search: ['纹理尺寸', '贴图尺寸', '分辨率', '宽高', '层数', 'textureSize', 'textureDimensions', 'resolution', 'size'],
  },
})
