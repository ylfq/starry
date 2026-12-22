/**
 * 受光材质着色节点（Lambert / Phong / Toon / Standard / Physical）共享的端口声明、参数规格与输入提取辅助。
 */

import type { NodeInputs } from '../../compile/NodeInputs'
import type { EnvCombineMode, LitSurfaceCommon } from '../../compile/ShaderOperations'
import type { GNode, InputPort } from '../../GraphTypes'
import { booleanParam, colorParam, enumParam, rangeParam, type ParamSpec } from '../../ParamSpecs'

/** 材质节点通用的基础色输入端口定义。 */
export const BASE_COLOR_PORT: InputPort = {
  key: 'baseColor',
  label: '基础色',
  type: 'color',
  section: '基础表面',
}

/** 受光材质共享的法线、凹凸高度、自发光与环境遮蔽端口列表。 */
export const LIT_COMMON_PORTS: readonly InputPort[] = [
  {
    key: 'normal',
    label: '法线',
    type: 'color',
    section: '法线与凹凸',
    description: '切线空间 [0, 1] RGB 法线贴图输入；未连接时使用网格法线',
  },
  {
    key: 'height',
    label: '凹凸高度',
    type: 'scalar',
    section: '法线与凹凸',
    description: '程序化标量高度场输入；经屏幕空间偏导自动生成微表面凹凸法线',
  },
  { key: 'emissive', label: '自发光', type: 'color', section: '自发光与遮蔽' },
  { key: 'ao', label: '环境遮蔽', type: 'scalar', section: '自发光与遮蔽' },
]

/** 构造带默认十六进制色值与说明文案的基础色参数规格。 */
export function makeBaseColorParam(defaultHex = '#d6ded9', description?: string): ParamSpec {
  return colorParam(
    'baseColor',
    '基础色',
    defaultHex,
    description ?? '材质漫反射或导体基色（自动执行 sRGB → 线性光照空间转换）',
    { section: '基础表面' },
  )
}

/** 构造环境反射混合模式（Multiply / Mix / Add）枚举参数规格。 */
export function makeEnvCombineParam(defaultMode: EnvCombineMode = 'multiply'): ParamSpec {
  return enumParam(
    'envCombine',
    '环境混合',
    defaultMode,
    [
      { value: 'multiply', label: '相乘 Multiply' },
      { value: 'mix', label: '混合 Mix' },
      { value: 'add', label: '相加 Add' },
    ],
    {
      section: '基础表面',
      segmented: true,
      description: '对应 Three.js BasicLightingModel 的 MultiplyOperation / MixOperation / AddOperation',
    },
  )
}

/** 安全读取环境反射混合模式，非法值时回退至默认模式。 */
export function readEnvCombineMode(raw: unknown, fallback: EnvCombineMode = 'multiply'): EnvCombineMode {
  return raw === 'mix' || raw === 'add' || raw === 'multiply' ? raw : fallback
}

/** 受光材质共享的折面着色、法线/凹凸强度、自发光强度、AO 与环境贴图强度参数规格。 */
export const LIT_COMMON_PARAMS: readonly ParamSpec[] = [
  booleanParam('flatShading', '折面低多边形着色', false, {
    section: '基础表面',
    description: '对应 Three.js flatShading（使用面片几何偏导法线 normalFlat）',
  }),
  rangeParam('normalScale', '法线贴图强度', 1, 0, 3, 0.01, {
    section: '法线与凹凸',
    port: false,
    softRange: true,
    description: '缩放切线空间法线贴图 XY 扰动强度（对应 Three.js normalScale）',
  }),
  rangeParam('bumpScale', '凹凸高度强度', 0.28, -2, 2, 0.01, {
    section: '法线与凹凸',
    port: false,
    softRange: true,
    description: '控制「凹凸高度」端口对着色法线的屏幕偏导微扰强度（对应 Three.js bumpScale）',
  }),
  colorParam('emissive', '自发光', '#000000', '不受外部光源影响的主动辐射颜色', {
    section: '自发光与遮蔽',
  }),
  rangeParam('emissiveIntensity', '发光强度', 1, 0, 10, 0.05, {
    section: '自发光与遮蔽',
    port: false,
    softRange: true,
    description: '自发光 HDR 倍增强度（对应 Three.js emissiveIntensity）',
  }),
  rangeParam('ao', '环境遮蔽', 1, 0, 1, 0.01, {
    section: '自发光与遮蔽',
    description: '环境漫射与镜面高光遮蔽系数（对应 Three.js aoMap / aoNode）',
  }),
  rangeParam('envMapIntensity', '环境贴图强度', 1, 0, 5, 0.05, {
    section: '自发光与遮蔽',
    port: false,
    softRange: true,
    description: '缩放 PMREM 环境贴图间接辐射与辐照度（对应 Three.js envMapIntensity）',
  }),
]

/** 受光材质通用端口对应的类型签名片段列表（用于拼接材质节点完整类型签名）。 */
export const LIT_COMMON_TYPE_ARGS = [
  'normal: vec<3, f32>',
  'height: f32',
  'emissive: f32 | vec<3, f32>',
  'ao: f32',
] as const

/** 从节点与输入读取器提取受光材质通用的基础色、折面开关、法线/凹凸、自发光、AO 与环境光强度字段。 */
export function readLitSurfaceCommon<T>(node: GNode, inputs: NodeInputs<T>): LitSurfaceCommon<T> {
  return {
    baseColor: inputs.swatch('baseColor'),
    ...(Boolean(node.params.flatShading) ? { flatShading: true } : {}),
    ...(inputs.connected('normal')
      ? {
          normal: inputs.swatch('normal'),
          normalScale: inputs.scalar('normalScale'),
        }
      : {}),
    ...(inputs.connected('height')
      ? {
          height: inputs.scalar('height'),
          bumpScale: inputs.scalar('bumpScale'),
        }
      : {}),
    emissive: inputs.swatch('emissive'),
    emissiveIntensity: inputs.scalar('emissiveIntensity'),
    ao: inputs.scalar('ao'),
    envMapIntensity: inputs.scalar('envMapIntensity'),
  }
}
