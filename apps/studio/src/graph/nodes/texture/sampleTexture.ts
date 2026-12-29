/**
 * 「纹理采样（Sample Texture）」统一多态纹理采样节点定义。
 * 依据接入纹理句柄自动切换端口签名：
 * - `texture2d`：支持常规过滤 / 三平面 / 显式 LOD / Mip 偏移 / 偏导梯度 / 纹素直读 / 双三次插值；
 * - `textureCube`：支持标准 3D 方向采样 / 显式 LOD / Mip 偏移；
 * - `texture3d`：支持三线性体采样 / 显式 LOD / Mip 偏移 / 整数体素直读；
 * - `texture2dArray`：支持 2D UV + `layer` 层索引的常规 / 三平面 / LOD / Bias / Grad / 纹素直读。
 */

import {
  splitOutput,
  type TextureSampleMode,
} from '../../compile/ShaderOperations'
import {
  isTexturePortType,
  type EnumOption,
  type GNode,
  type InputPort,
  type NodeDefinition,
  type TexturePortType,
} from '../../GraphTypes'
import { defineNode } from '../../NodeDefinitionFactory'
import { enumParam, rangeParam, type ParamSpec } from '../../ParamSpecs'

const MODE_OPTIONS_2D: readonly EnumOption[] = [
  { value: 'sample', label: '常规过滤' },
  { value: 'triplanar', label: '三平面投射' },
  { value: 'level', label: '显式 LOD' },
  { value: 'bias', label: 'Mip 偏移' },
  { value: 'grad', label: '偏导梯度' },
  { value: 'load', label: '纹素直读' },
  { value: 'bicubic', label: '双三次平滑' },
]

const MODE_OPTIONS_CUBE: readonly EnumOption[] = [
  { value: 'sample', label: '方向采样' },
  { value: 'level', label: '显式 LOD' },
  { value: 'bias', label: 'Mip 偏移' },
]

const MODE_OPTIONS_3D: readonly EnumOption[] = [
  { value: 'sample', label: '三线性体采样' },
  { value: 'level', label: '显式 LOD' },
  { value: 'bias', label: 'Mip 偏移' },
  { value: 'load', label: '体素直读' },
]

const MODE_OPTIONS_2D_ARRAY: readonly EnumOption[] = [
  { value: 'sample', label: '常规过滤' },
  { value: 'triplanar', label: '三平面投射' },
  { value: 'level', label: '显式 LOD' },
  { value: 'bias', label: 'Mip 偏移' },
  { value: 'grad', label: '偏导梯度' },
  { value: 'load', label: '纹素直读' },
]

/** 按纹理类型返回合法的采样方式枚举选项列表。 */
export function sampleModeOptionsFor(texType: TexturePortType): readonly EnumOption[] {
  switch (texType) {
    case 'textureCube':
      return MODE_OPTIONS_CUBE
    case 'texture3d':
      return MODE_OPTIONS_3D
    case 'texture2dArray':
      return MODE_OPTIONS_2D_ARRAY
    default:
      return MODE_OPTIONS_2D
  }
}

/** 将节点参数规整为目标纹理类型支持的合法采样方式。 */
export function resolveSampleTextureMode(
  rawMode: unknown,
  texType: TexturePortType,
): TextureSampleMode {
  const opts = sampleModeOptionsFor(texType)
  if (typeof rawMode === 'string' && opts.some(o => o.value === rawMode)) {
    return rawMode as TextureSampleMode
  }
  return 'sample'
}

/** 计算「纹理采样」节点在当前纹理签名与采样方式下应在画布卡片显示的输入端口键集合。 */
export function visibleSampleTextureInputKeys(
  node: { readonly signature?: GNode['signature'] | undefined; readonly params: GNode['params'] },
  connectedInputs?: ReadonlySet<string>,
): Set<string> {
  const texType: TexturePortType = isTexturePortType(node.signature) ? node.signature : 'texture2d'
  const mode = resolveSampleTextureMode(node.params.mode, texType)
  const keys = new Set<string>(['texture'])

  if (texType === 'texture2dArray') {
    keys.add('layer')
  }

  switch (mode) {
    case 'sample':
      keys.add('coord')
      break
    case 'triplanar':
      break
    case 'level':
    case 'bicubic':
      keys.add('coord')
      keys.add('lod')
      break
    case 'bias':
      keys.add('coord')
      keys.add('bias')
      break
    case 'grad':
      keys.add('coord')
      keys.add('ddx')
      keys.add('ddy')
      break
    case 'load':
      keys.add('texel')
      keys.add('lod')
      break
  }

  if (connectedInputs) {
    for (const k of connectedInputs) keys.add(k)
  }
  return keys
}

/** 计算「纹理采样」节点在右侧检查器中当前需要显示的参数键集合（隐藏与当前采样方式无关的参数）。 */
export function visibleSampleTextureParamKeys(
  node: { readonly signature?: GNode['signature'] | undefined; readonly params: GNode['params'] },
  connectedInputs?: ReadonlySet<string>,
): Set<string> {
  const texType: TexturePortType = isTexturePortType(node.signature) ? node.signature : 'texture2d'
  const mode = resolveSampleTextureMode(node.params.mode, texType)
  const keys = new Set<string>(['mode'])

  if (texType === 'texture2dArray') keys.add('layer')
  if (mode === 'level' || mode === 'load' || mode === 'bicubic' || connectedInputs?.has('lod')) {
    keys.add('lod')
  }
  if (mode === 'bias' || connectedInputs?.has('bias')) {
    keys.add('bias')
  }
  return keys
}

function buildInputsFor(texType: TexturePortType): InputPort[] {
  const texLabels: Record<TexturePortType, { label: string; desc: string }> = {
    texture2d: {
      label: '二维纹理',
      desc: '待采样的二维纹理句柄（从二维纹理「自定义输入」节点接入）',
    },
    textureCube: {
      label: '立方体贴图',
      desc: '待采样的立方体贴图句柄（从立方体贴图「自定义输入」节点接入）',
    },
    texture3d: {
      label: '三维体纹理',
      desc: '待采样的三维体纹理句柄（从三维体纹理「自定义输入」节点接入）',
    },
    texture2dArray: {
      label: '纹理数组',
      desc: '待采样的二维纹理数组句柄（从二维纹理数组「自定义输入」节点接入）',
    },
  }

  const inputs: InputPort[] = [
    {
      key: 'texture',
      label: texLabels[texType].label,
      type: texType,
      description: texLabels[texType].desc,
    },
  ]

  if (texType === 'textureCube') {
    inputs.push({
      key: 'coord',
      label: '方向向量',
      type: 'color',
      description: '三维采样方向向量（未连线时默认取世界反射方向）',
    })
  } else if (texType === 'texture3d') {
    inputs.push({
      key: 'coord',
      label: 'UVW 坐标',
      type: 'color',
      description: '三维归一化体积坐标 [0, 1]³（未连线时默认按网格局部位置映射）',
    })
    inputs.push({
      key: 'texel',
      label: '体素坐标',
      type: 'ivec3',
      description: '体素直读整数坐标 ivec3（未连线时按 UVW 与纹理尺寸自动换算）',
    })
  } else {
    inputs.push({
      key: 'coord',
      label: 'UV 坐标',
      type: 'uv',
      description: '采样使用的二维 UV 坐标（未连线时默认取网格 UV 0）',
    })
    if (texType === 'texture2dArray') {
      inputs.push({
        key: 'layer',
        label: '数组层',
        type: 'int',
        description: '二维纹理数组层索引（从 0 开始，支持外部表达式动态驱动）',
      })
    }
    inputs.push(
      {
        key: 'texel',
        label: '纹素坐标',
        type: 'ivec2',
        description: '纹素直读整数像素坐标 ivec2（未连线时按 UV 与纹理尺寸自动换算）',
      },
      {
        key: 'ddx',
        label: '偏导 ddx',
        type: 'uv',
        description: '屏幕 X 方向 UV 偏导向量（未连线时自动取片元屏幕偏导 dpdx）',
      },
      {
        key: 'ddy',
        label: '偏导 ddy',
        type: 'uv',
        description: '屏幕 Y 方向 UV 偏导向量（未连线时自动取片元屏幕偏导 dpdy）',
      },
    )
  }

  return inputs
}

function buildParamsFor(texType: TexturePortType): ParamSpec[] {
  const modeOptions = sampleModeOptionsFor(texType)
  const params: ParamSpec[] = [
    enumParam('mode', '采样方式', 'sample', modeOptions, {
      control: texType === 'textureCube' ? 'segmented' : 'select',
      inline: true,
      description: '选择纹理采样算法（常规过滤 / 三平面 / 显式 LOD / Mip 偏移 / 偏导梯度 / 纹素直读 / 双三次平滑）',
    }),
  ]

  if (texType === 'texture2dArray') {
    params.push(
      rangeParam('layer', '数组层', 0, 0, 15, 1, {
        valueType: 'int',
        softRange: true,
        description: '二维纹理数组的目标层索引（0 起，超出范围时由硬件钳制）',
      }),
    )
  }

  params.push(
    rangeParam('lod', 'Mip 层级', 0, 0, 10, 0.1, {
      softRange: true,
      description: '显式 Mip LOD 层级（0 为最高清原图，支持顶点着色器采样；纹素直读时自动取整）',
    }),
    rangeParam('bias', 'Mip 偏移', 0, -4, 4, 0.1, {
      softRange: true,
      description: '在自动 Mip 层级基础上叠加的偏移量（正值更模糊、负值更锐利；非片元阶段安全回退至 LOD 0）',
    }),
  )

  return params
}

/** 统一多态纹理采样节点：自动适配 2D / 立方体 / 3D / 2D 数组，并按采样方式动态切换端口。 */
export const sampleTextureNode: NodeDefinition = defineNode({
  kind: 'sampleTexture',
  label: '纹理采样',
  en: 'Sample Texture',
  color: '#d4956a',
  icon: 'imageTexture',
  description:
    '多态纹理采样节点：自动适配二维纹理（texture_2d）、立方体贴图（texture_cube）、三维体纹理（texture_3d）与二维纹理数组（texture_2d_array），支持常规过滤、三平面投射、显式 LOD、Mip 偏移、偏导梯度、整数纹素直读与双三次平滑采样。',
  types: [
    '(texture: texture2d, coord: vec2<f32>, lod: f32, bias: f32, ddx: vec2<f32>, ddy: vec2<f32>, texel: vec2<i32>): (color: vec3<f32>, alpha: f32)',
    '(texture: textureCube, coord: vec3<f32>, lod: f32, bias: f32): (color: vec3<f32>, alpha: f32)',
    '(texture: texture3d, coord: vec3<f32>, lod: f32, bias: f32, texel: vec3<i32>): (color: vec3<f32>, alpha: f32)',
    '(texture: texture2dArray, coord: vec2<f32>, layer: i32, lod: f32, bias: f32, ddx: vec2<f32>, ddy: vec2<f32>, texel: vec2<i32>): (color: vec3<f32>, alpha: f32)',
  ],
  idStyle: 'pivot',
  preferredFirst: 'texture2d',
  overloadable: true,
  signatureSelectable: true,
  previewType: 'color',
  spatial: true,
  monomorph({ inputs: sigInputs }) {
    const rawTexType = sigInputs[0]?.type
    const texType: TexturePortType = isTexturePortType(rawTexType) ? rawTexType : 'texture2d'
    return {
      inputs: buildInputsFor(texType),
      outputs: [
        { key: 'color', label: '颜色', type: 'color' },
        { key: 'alpha', label: 'Alpha', type: 'scalar' },
      ],
      params: buildParamsFor(texType),
      previewType: 'color',
      compile({ node, uv, ops, inputs }) {
        const mode = resolveSampleTextureMode(node.params.mode, texType)
        const tex = inputs.input('texture', ops.zero(texType))
        const hasCoord = inputs.connected('coord')
        const coord =
          texType === 'texture2d' || texType === 'texture2dArray'
            ? inputs.input('coord', uv)
            : hasCoord
              ? inputs.input('coord', ops.zero('color'))
              : undefined
        const layer = texType === 'texture2dArray' ? inputs.typed('layer', 'int', [0]) : undefined
        const lod =
          mode === 'level' || mode === 'load' || mode === 'bicubic' ? inputs.scalar('lod') : undefined
        const bias = mode === 'bias' ? inputs.scalar('bias') : undefined
        const ddx =
          mode === 'grad' && inputs.connected('ddx') ? inputs.input('ddx', ops.zero('uv')) : undefined
        const ddy =
          mode === 'grad' && inputs.connected('ddy') ? inputs.input('ddy', ops.zero('uv')) : undefined
        const texel =
          mode === 'load' && inputs.connected('texel')
            ? inputs.input('texel', ops.zero(texType === 'texture3d' ? 'ivec3' : 'ivec2'))
            : undefined

        const sampled = ops.sampleTexture({
          texture: tex,
          textureType: texType,
          mode,
          ...(coord !== undefined ? { coord } : {}),
          ...(layer !== undefined ? { layer } : {}),
          ...(lod !== undefined ? { lod } : {}),
          ...(bias !== undefined ? { bias } : {}),
          ...(ddx !== undefined ? { ddx } : {}),
          ...(ddy !== undefined ? { ddy } : {}),
          ...(texel !== undefined ? { texel } : {}),
        })
        return splitOutput(sampled.color, { color: sampled.color, alpha: sampled.alpha })
      },
    }
  },
  compile({ uv, ops, inputs }) {
    const sampled = ops.sampleTexture({
      texture: inputs.input('texture', ops.zero('texture2d')),
      textureType: 'texture2d',
      mode: 'sample',
      coord: inputs.input('coord', uv),
    })
    return splitOutput(sampled.color, { color: sampled.color, alpha: sampled.alpha })
  },
  library: {
    name: '纹理采样',
    group: '纹理与法线',
    search: [
      '纹理',
      '贴图',
      '采样',
      '三平面',
      '立方体',
      '三维纹理',
      '体纹理',
      '纹理数组',
      '双三次',
      '直读',
      'lod',
      'bias',
      'grad',
      'load',
      'bicubic',
      'triplanar',
      'cube',
      '3d',
      'array',
      'sample',
      'texture',
    ],
  },
})
