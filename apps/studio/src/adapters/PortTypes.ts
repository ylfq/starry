/**
 * 节点端口类型的视觉配色、中文说明、WGSL 短名称与分组选项表。
 * 画布端口圆点、连线渐变色、类型下拉菜单以及悬浮提示统一从此模块读取配色，
 * 将 19 种原生 WGSL 类型分配到色轮中清晰区分的色相区间。
 */

import { UNIFORM_TEXTURE_TYPES, type MaterialUniformType, type PortType, type TexturePortType } from '../graph'
import { typeName, type MathType } from '../math'

/** 单个端口类型的展示元数据。 */
export interface PortStyle {
  /** 端口与连线使用的十六进制配色。 */
  color: string
  /** 面向用户的中文类型名称。 */
  name: string
  /** 完整 WGSL 类型名（如 `vec3<f32>`）。 */
  shader: string
  /** 端口旁紧凑显示的短名称。 */
  short: string
}

const typed = (type: MathType, color: string, name: string, short: string = typeName(type)): PortStyle => ({
  color,
  name,
  shader: typeName(type),
  short,
})

/** 四类 WebGPU 纹理句柄端口与 Uniform 的展示样式元数据。 */
export const TEXTURE_PORT_STYLES: Record<TexturePortType, PortStyle> = {
  texture2d: {
    color: '#D4956A',
    name: '二维纹理',
    shader: 'texture_2d<f32>',
    short: 'tex2d',
  },
  textureCube: {
    color: '#5AB8F0',
    name: '立方体贴图',
    shader: 'texture_cube<f32>',
    short: 'texCube',
  },
  texture3d: {
    color: '#A986F5',
    name: '三维体纹理',
    shader: 'texture_3d<f32>',
    short: 'tex3d',
  },
  texture2dArray: {
    color: '#E09F5A',
    name: '二维纹理数组',
    shader: 'texture_2d_array<f32>',
    short: 'tex2d[]',
  },
}

/** 二维纹理句柄展示样式兼容别名。 */
export const TEXTURE_UNIFORM_STYLE: PortStyle = TEXTURE_PORT_STYLES.texture2d

/** 全部 23 种端口类型（19 种 WGSL 数学类型 + 4 种 WebGPU 纹理句柄）的统一视觉样式表。 */
export const portTypes: Record<PortType, PortStyle> = {
  // 浮点类型（高辨识度主色：青 / 翠绿 / 暖金橙 / 洋红）
  scalar: typed('scalar', '#48D8E8', '浮点标量', 'f32'),
  uv: typed('uv', '#56DE84', '二维浮点向量', 'vec2<f32>'),
  color: typed('color', '#FFB44A', '三维浮点向量 / RGB', 'vec3<f32>'),
  vec4: typed('vec4', '#EE7AE8', '四维浮点向量'),
  // 有符号整数家族（天蓝 → 钴蓝 → 靛蓝）
  int: typed('int', '#92C8FF', '有符号整数', 'i32'),
  ivec2: typed('ivec2', '#6AAEFF', '二维整数向量'),
  ivec3: typed('ivec3', '#5E93FF', '三维整数向量'),
  ivec4: typed('ivec4', '#7C85FF', '四维整数向量'),
  // 无符号整数家族（柠檬黄 → 黄绿 → 青柠）
  uint: typed('uint', '#EDE05C', '无符号整数', 'u32'),
  uvec2: typed('uvec2', '#D4E054', '二维无符号整数向量'),
  uvec3: typed('uvec3', '#B8DA4E', '三维无符号整数向量'),
  uvec4: typed('uvec4', '#98D14E', '四维无符号整数向量'),
  // 布尔家族（珊瑚粉 → 绯红 → 莓红）
  bool: typed('bool', '#FF9EA0', '布尔值', 'bool'),
  bvec2: typed('bvec2', '#FA7B82', '二维布尔向量'),
  bvec3: typed('bvec3', '#F25F70', '三维布尔向量'),
  bvec4: typed('bvec4', '#EC5885', '四维布尔向量'),
  // 矩阵家族（薰衣草紫 → 紫罗兰 → 深紫）
  mat2: typed('mat2', '#D2B5FF', '2 × 2 矩阵', 'mat2'),
  mat3: typed('mat3', '#B68EFF', '3 × 3 矩阵', 'mat3'),
  mat4: typed('mat4', '#9E6EFF', '4 × 4 矩阵', 'mat4'),
  // 纹理资源句柄
  texture2d: TEXTURE_PORT_STYLES.texture2d,
  textureCube: TEXTURE_PORT_STYLES.textureCube,
  texture3d: TEXTURE_PORT_STYLES.texture3d,
  texture2dArray: TEXTURE_PORT_STYLES.texture2dArray,
}

/** 查询材质级 Uniform 类型（含 19 种 WGSL 数学类型与 `texture2d`）对应的视觉展示样式。 */
export function uniformTypeStyle(type: MaterialUniformType): PortStyle {
  return portTypes[type]
}

/** 分组下拉菜单兼容结构（避免适配器层反向依赖 Vue 组件类型）。 */
export interface TypeSelectGroup<TValue extends string = MathType> {
  readonly label: string
  readonly options: readonly {
    readonly value: TValue
    readonly label: string
    readonly badge: string
    readonly dotColor: string
  }[]
}

const RAW_WGSL_TYPE_GROUPS: readonly { readonly label: string; readonly types: readonly MathType[] }[] = [
  { label: '浮点标量与向量', types: ['scalar', 'uv', 'color', 'vec4'] },
  { label: '有符号整数', types: ['int', 'ivec2', 'ivec3', 'ivec4'] },
  { label: '无符号整数', types: ['uint', 'uvec2', 'uvec3', 'uvec4'] },
  { label: '布尔', types: ['bool', 'bvec2', 'bvec3', 'bvec4'] },
  { label: '浮点方阵', types: ['mat2', 'mat3', 'mat4'] },
]

function buildTypeSelectGroups(
  groups: readonly { readonly label: string; readonly types: readonly MathType[] }[],
): readonly TypeSelectGroup<MathType>[] {
  return groups.map(grp => ({
    label: grp.label,
    options: grp.types.map(t => ({
      value: t,
      label: portTypes[t].name,
      badge: portTypes[t].shader,
      dotColor: portTypes[t].color,
    })),
  }))
}

/** 全部 19 种 WGSL 数学类型的标准分组选项表（供自定义节点纯运算端口使用）。 */
export const WGSL_ALL_TYPE_SELECT_GROUPS: readonly TypeSelectGroup<MathType>[] = buildTypeSelectGroups(RAW_WGSL_TYPE_GROUPS)

/** 材质级 Uniform 支持的全部 23 种类型分组选项表（19 种 WGSL 数学类型 + 4 种 WebGPU 纹理类型）。 */
export const WGSL_UNIFORM_TYPE_SELECT_GROUPS: readonly TypeSelectGroup<MaterialUniformType>[] = [
  ...WGSL_ALL_TYPE_SELECT_GROUPS,
  {
    label: '纹理贴图',
    options: UNIFORM_TEXTURE_TYPES.map(t => ({
      value: t,
      label: TEXTURE_PORT_STYLES[t].name,
      badge: TEXTURE_PORT_STYLES[t].shader,
      dotColor: TEXTURE_PORT_STYLES[t].color,
    })),
  },
]

/** 顶点属性支持的 12 种浮点与整数 WGSL 类型分组选项表（供材质 Attribute 使用）。 */
export const WGSL_ATTRIBUTE_TYPE_SELECT_GROUPS: readonly TypeSelectGroup<MathType>[] = buildTypeSelectGroups(
  RAW_WGSL_TYPE_GROUPS.slice(0, 3),
)
