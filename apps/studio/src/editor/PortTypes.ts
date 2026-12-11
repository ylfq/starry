/**
 * 节点端口类型的视觉配色、中文说明与 WGSL 短名称定义。
 * 画布端口圆点、连线渐变色、类型图例以及悬浮提示统一从此模块读取配色，
 * 将 19 种原生 WGSL 类型分配到色轮中清晰区分的色相区间。
 */

import { inputsOf, isKind, outputTypeOf, type GNode, type PortType } from '../graph'
import { typeName } from '../math'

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

const typed = (type: PortType, color: string, name: string, short: string = typeName(type)): PortStyle => ({
  color,
  name,
  shader: typeName(type),
  short,
})

/** 全部 19 种端口类型的统一视觉样式表。 */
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
}

/** 查询节点指定输入端口（或省略 `inputKey` 时为主输出）的当前具体类型。 */
export function portTypeOf(node: GNode | undefined, inputKey?: string): PortType | null {
  if (!node || !isKind(node.kind)) return null
  if (inputKey === undefined) return outputTypeOf(node)
  return inputsOf(node).find(port => port.key === inputKey)?.type ?? null
}

/** 计算一条连线起点与终点的颜色及是否需要线性渐变过渡。 */
export function wireColors(from: PortType, to: PortType): { start: string; end: string; mixed: boolean } {
  return { start: portTypes[from].color, end: portTypes[to].color, mixed: from !== to }
}
