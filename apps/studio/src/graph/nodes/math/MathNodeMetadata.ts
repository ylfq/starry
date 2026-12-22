/**
 * 数学节点的中文端口描述字典、默认值推导、参数控件规格生成与运算库分类映射。
 */

import {
  isScalarType,
  laneCount,
  laneType,
  matrixIdentity,
  matrixSize,
  unit,
  type MathInput,
  type MathType,
  type ScalarType,
  type Width,
} from '../../../math'
import type { GenWidth } from '../../../adapters/wgslTypeDomain'
import { rangeParam, tupleParam, type ParamSpec } from '../../ParamSpecs'
import { matrixMathGroup, packingMathGroup } from './MathNodeConstants'

/** 单态化端口动态推导回调函数接收的上下文信息。 */
export interface TypedMathParamInfo {
  key: string
  type: MathType
  width: GenWidth
  scalar: ScalarType
  clauseIndex: number
  laneIndex?: number
}

/** 单个数学输入端口的中文标签、说明与按标量类型区分的默认值配置。 */
export interface TypedMathParamSpec {
  label?: string
  description?: string
  /** 通用默认值：数字广播到全部分量，数组按分量填充；`'unit'` 取 e0，`'unit1'` 取 e1，`'identity'` 取单位阵。 */
  default?: number | number[] | 'unit' | 'unit1' | 'identity' | ((info: TypedMathParamInfo) => number | number[])
  /** 仅针对 `f32` / `vecN<f32>` 覆写默认值。 */
  f32?: number | number[]
  /** 仅针对 `i32` / `vecN<i32>` 覆写默认值。 */
  i32?: number | number[]
  /** 仅针对 `u32` / `vecN<u32>` 覆写默认值。 */
  u32?: number | number[]
  /** 仅针对 `bool` / `vecN<bool>` 覆写默认值。 */
  bool?: number | number[]
}

/** 各数学节点按 `kind -> portKey` 索引的默认中文端口说明表。 */
const mathInputDescriptions: Record<string, Record<string, string>> = {
  add: { a: '参与相加的第一个操作数', b: '参与相加的第二个操作数' },
  subtract: { a: '被减数', b: '减数' },
  product: { a: '参与相乘的左操作数', b: '参与相乘的右操作数' },
  divide: { a: '被除数', b: '除数（浮点为零时结果为 0）' },
  min: { a: '参与比较的第一个值', b: '参与比较的第二个值' },
  max: { a: '参与比较的第一个值', b: '参与比较的第二个值' },
  sin: { a: '输入的弧度角' },
  cos: { a: '输入的弧度角' },
  fract: { a: '待提取小数部分的输入值' },
  abs: { a: '待取绝对值的输入值' },
  'wgsl.remainder': { a: '被除数', b: '用于取余的除数' },
  'wgsl.fma': { a: '乘加运算的第一个乘数', b: '乘加运算的第二个乘数', c: '乘积后叠加的加数' },
  'wgsl.negate': { a: '待取反的输入值' },
  'wgsl.sign': { a: '待提取符号（-1 / 0 / 1）的输入值' },
  'wgsl.pow': { a: '幂运算的底数', b: '幂运算的指数' },
  'wgsl.atan2': { a: '纵坐标分量 Y', b: '横坐标分量 X' },
  'wgsl.tan': { a: '输入的弧度角' },
  'wgsl.sinh': { a: '输入的双曲角（弧度）' },
  'wgsl.cosh': { a: '输入的双曲角（弧度）' },
  'wgsl.tanh': { a: '输入的双曲角（弧度）' },
  'wgsl.asin': { a: '待求反正弦角的正弦值' },
  'wgsl.acos': { a: '待求反余弦角的余弦值' },
  'wgsl.atan': { a: '待求反正切角的正切值' },
  'wgsl.asinh': { a: '待求反双曲正弦的值' },
  'wgsl.acosh': { a: '待求反双曲余弦的值' },
  'wgsl.atanh': { a: '待求反双曲正切的值' },
  'wgsl.degrees': { a: '待转换为角度制的弧度值' },
  'wgsl.radians': { a: '待转换为弧度制的角度值' },
  'wgsl.clamp': { a: '待限制范围的输入值', b: '允许输出的最小下界', c: '允许输出的最大上界' },
  'wgsl.mix': { a: '权重为 0 时的起始值', b: '权重为 1 时的目标值', c: '在起点与终点之间插值的权重' },
  'wgsl.saturate': { a: '待钳制到 [0, 1] 区间的输入值' },
  'wgsl.smoothstep': { a: '平滑过渡开始的起始阈值', b: '平滑过渡结束的目标阈值', c: '待执行平滑插值的采样值' },
  'wgsl.step': { a: '阶跃跳变的比较阈值', b: '与阈值比较的输入值（大于等于阈值输出 1）' },
  'wgsl.select': { a: '条件为假时选用的值', b: '条件为真时选用的值', c: '决定选用前项或后项的布尔条件' },
  'wgsl.ldexp': { a: '浮点尾数部分', b: '以 2 为底的整数幂指数' },
  'wgsl.extractBits': { a: '待提取比特位的源整数', b: '起始比特偏移位置', c: '需要提取的连续比特位数' },
  'wgsl.insertBits': {
    a: '被写入比特位的基准整数',
    b: '提供待插入比特位的源整数',
    c: '插入起始比特偏移位置',
    d: '需要替换的连续比特位数',
  },
  'wgsl.shiftLeft': { a: '待向左移位的整数', b: '左移的比特位数' },
  'wgsl.shiftRight': { a: '待向右移位的整数', b: '右移的比特位数' },
  'wgsl.column': { a: '待提取列向量的源方阵', b: '要提取的列下标（从 0 开始）' },
  'wgsl.element': { a: '待提取分量的源向量', b: '要提取的分量下标（从 0 开始）' },
  'wgsl.determinant': { a: '待计算行列式的源方阵' },
  'wgsl.transpose': { a: '待转置的源方阵' },
  'wgsl.distance': { a: '参与计算距离的第一个点', b: '参与计算距离的第二个点' },
  'wgsl.dot': { a: '参与点积运算的第一个向量', b: '参与点积运算的第二个向量' },
  'wgsl.cross': { a: '参与叉积运算的第一个三维向量', b: '参与叉积运算的第二个三维向量' },
  'wgsl.length': { a: '待计算欧氏长度的源向量' },
  'wgsl.normalize': { a: '待归一化的源向量' },
  'wgsl.faceForward': { a: '待定向调整的法线向量', b: '入射方向向量', c: '用于判定正反面的参考法线' },
  'wgsl.reflect': { a: '入射方向向量', b: '表面法线向量' },
  'wgsl.refract': { a: '入射方向向量', b: '表面法线向量', c: '入射介质与折射介质的折射率之比' },
  'wgsl.splat': { a: '复制到目标向量各分量的标量值' },
  'wgsl.value': { a: '输出的常数值' },
  'wgsl.all': { a: '待判断是否全为真的布尔值或布尔向量' },
  'wgsl.any': { a: '待判断是否存在真值的布尔值或布尔向量' },
}

/** 各数学节点按 `kind -> portKey` 索引的具名输入端口标签表（不可具名的单输入运算统一回退为 `'输入值'`）。 */
const mathInputLabels: Record<string, Record<string, string>> = {
  subtract: { a: '被减数', b: '减数' },
  divide: { a: '被除数', b: '除数' },
  'wgsl.remainder': { a: '被除数', b: '除数' },
  sin: { a: '弧度' },
  cos: { a: '弧度' },
  'wgsl.tan': { a: '弧度' },
  'wgsl.sinh': { a: '弧度' },
  'wgsl.cosh': { a: '弧度' },
  'wgsl.tanh': { a: '弧度' },
  'wgsl.degrees': { a: '弧度' },
  'wgsl.radians': { a: '角度' },
  'wgsl.asin': { a: '正弦值' },
  'wgsl.acos': { a: '余弦值' },
  'wgsl.atan': { a: '正切值' },
  'wgsl.atan2': { a: '纵坐标 Y', b: '横坐标 X' },
  'wgsl.pow': { a: '底数', b: '指数' },
  'wgsl.select': { a: '假分支', b: '真分支', c: '条件' },
  'wgsl.extractBits': { a: '源整数' },
  'wgsl.insertBits': { a: '基准整数', b: '插入整数' },
  'wgsl.shiftLeft': { a: '源整数' },
  'wgsl.shiftRight': { a: '源整数' },
  'wgsl.column': { a: '矩阵' },
  'wgsl.element': { a: '向量' },
  'wgsl.determinant': { a: '矩阵' },
  'wgsl.transpose': { a: '矩阵' },
  'wgsl.distance': { a: '起点', b: '终点' },
  'wgsl.length': { a: '向量' },
  'wgsl.normalize': { a: '向量' },
  'wgsl.faceForward': { a: '待调法线', b: '入射向量', c: '参考法线' },
  'wgsl.reflect': { a: '入射向量', b: '表面法线' },
  'wgsl.refract': { a: '入射向量', b: '表面法线', c: '折射率比' },
  'wgsl.splat': { a: '标量' },
  'wgsl.value': { a: '常量' },
  'wgsl.all': { a: '布尔值' },
  'wgsl.any': { a: '布尔值' },
  'wgsl.logicalNot': { a: '布尔值' },
}

/** 按节点 `kind` 与端口键解析多态数学节点的输入端口名称（可具名用具名，不可具名单输入统一使用 `'输入值'`）。 */
export function resolveMathInputLabel(kind: string, key: string, inputCount: number): string {
  const explicit = mathInputLabels[kind]?.[key]
  if (explicit) return explicit
  if (/^wgsl\.pack/.test(kind)) return '源向量'
  if (/^wgsl\.unpack/.test(kind)) return '打包整数'
  if (inputCount === 1) return '输入值'
  return key.toUpperCase()
}

/** 各数学节点按 `kind` 索引的具名输出端口名称表（不可具名的通用运算统一回退为 `'输出值'`）。 */
const mathOutputLabels: Record<string, string> = {
  combine: '向量',
  combineMatrix: '矩阵',
  add: '和',
  subtract: '差',
  product: '积',
  divide: '商',
  'wgsl.remainder': '余数',
  'wgsl.fma': '乘加值',
  abs: '绝对值',
  min: '最小值',
  max: '最大值',
  fract: '小数部分',
  'wgsl.ceil': '取整值',
  'wgsl.floor': '取整值',
  'wgsl.round': '取整值',
  'wgsl.trunc': '取整值',
  sin: '正弦值',
  cos: '余弦值',
  'wgsl.tan': '正切值',
  'wgsl.sinh': '双曲正弦',
  'wgsl.cosh': '双曲余弦',
  'wgsl.tanh': '双曲正切',
  'wgsl.pow': '幂值',
  'wgsl.sqrt': '平方根',
  'wgsl.inverseSqrt': '平方根倒数',
  'wgsl.exp': '指数值',
  'wgsl.exp2': '指数值',
  'wgsl.log': '对数值',
  'wgsl.log2': '对数值',
  'wgsl.negate': '相反数',
  'wgsl.sign': '符号',
  'wgsl.radians': '弧度',
  'wgsl.degrees': '角度',
  'wgsl.asin': '弧度',
  'wgsl.acos': '弧度',
  'wgsl.atan': '弧度',
  'wgsl.atan2': '弧度',
  'wgsl.clamp': '钳制值',
  'wgsl.saturate': '钳制值',
  'wgsl.mix': '插值',
  'wgsl.smoothstep': '平滑值',
  'wgsl.step': '阶跃值',
  'wgsl.select': '选择值',
  'wgsl.modfFract': '小数部分',
  'wgsl.modfWhole': '整数部分',
  'wgsl.frexpFract': '尾数',
  'wgsl.frexpExp': '指数',
  'wgsl.ldexp': '缩放值',
  'wgsl.quantizeToF16': '量化值',
  'wgsl.column': '列向量',
  'wgsl.element': '分量',
  'wgsl.determinant': '行列式',
  'wgsl.transpose': '转置矩阵',
  'wgsl.distance': '距离',
  'wgsl.dot': '点积',
  'wgsl.dot4I8Packed': '点积',
  'wgsl.dot4U8Packed': '点积',
  'wgsl.cross': '叉积',
  'wgsl.length': '长度',
  'wgsl.normalize': '单位向量',
  'wgsl.faceForward': '定向法线',
  'wgsl.reflect': '反射向量',
  'wgsl.refract': '折射向量',
  'wgsl.splat': '向量',
  'wgsl.value': '常量',
  'wgsl.all': '布尔值',
  'wgsl.any': '布尔值',
  'wgsl.logicalAnd': '布尔值',
  'wgsl.logicalOr': '布尔值',
  'wgsl.logicalNot': '布尔值',
  'wgsl.eq': '布尔值',
  'wgsl.notEqual': '布尔值',
  'wgsl.lessThan': '布尔值',
  'wgsl.lessEqual': '布尔值',
  'wgsl.greaterThan': '布尔值',
  'wgsl.greaterEqual': '布尔值',
  'wgsl.countOneBits': '位数',
  'wgsl.countLeadingZeros': '位数',
  'wgsl.countTrailingZeros': '位数',
  'wgsl.firstLeadingBit': '位索引',
  'wgsl.firstTrailingBit': '位索引',
  'wgsl.extractBits': '位段值',
  'wgsl.insertBits': '合成整数',
  'wgsl.shiftLeft': '移位值',
  'wgsl.shiftRight': '移位值',
  'wgsl.reverseBits': '反转值',
  'wgsl.castBool': '布尔值',
}

/** 按节点 `kind` 解析多态数学节点的语义化输出端口名称（不可具名时统一回退为 `'输出值'`）。 */
export function resolveMathOutputLabel(kind: string): string {
  const explicit = mathOutputLabels[kind]
  if (explicit) return explicit
  if (/^wgsl\.pack/.test(kind)) return '打包值'
  if (/^wgsl\.unpack/.test(kind)) return '解包向量'
  if (/^wgsl\.(cast|bitcast)F32$/.test(kind)) return '浮点值'
  if (/^wgsl\.(cast|bitcast)I32$/.test(kind)) return '整数值'
  if (/^wgsl\.(cast|bitcast)U32$/.test(kind)) return '无符号值'
  return '输出值'
}

/** 按优先级查找或生成数学输入端口的中文说明文本（显式说明 > 字典 > 模式匹配 > 序数回退）。 */
export function resolveMathInputDescription(kind: string, input: MathInput, inputCount: number): string {
  if (input.description) return input.description
  const explicit = mathInputDescriptions[kind]?.[input.key]
  if (explicit) return explicit
  if (/^wgsl\.(eq|notEqual|lessThan|lessEqual|greaterThan|greaterEqual)$/.test(kind)) {
    return input.key === 'a' ? '位于比较运算符左侧的值' : '位于比较运算符右侧的值'
  }
  if (/^wgsl\.pack/.test(kind)) return '待压缩打包的源向量'
  if (/^wgsl\.unpack/.test(kind)) return '待解包的 32 位无符号整数'
  if (/^wgsl\.(cast|bitcast)/.test(kind)) return '待执行类型转换的源值'
  if (inputCount === 1) return '待参与运算的输入值'
  const ordinal: Record<string, string> = { a: '第一个', b: '第二个', c: '第三个', d: '第四个' }
  return `参与运算的${ordinal[input.key] ?? ''}操作数`
}

/** 由数学输入描述符生成对应的 UI 参数控件规格（标量用 `rangeParam`，向量/矩阵用 `tupleParam`）。 */
export function mathParamSpec(kind: string, input: MathInput, inputCount: number): ParamSpec {
  const { key, label, type, defaults } = input
  const description = resolveMathInputDescription(kind, input, inputCount)
  if (!isScalarType(type)) return tupleParam(key, label, type, defaults.slice(), description)
  if (type === 'bool') return rangeParam(key, label, defaults[0]!, 0, 1, 1, { valueType: type, description })
  return rangeParam(key, label, defaults[0]!, type === 'uint' ? 0 : -10, 10, laneType(type) === 'scalar' ? 0.01 : 1, {
    valueType: type,
    softRange: true,
    description,
  })
}

/** 推导单个数学输入端口在不同标量族与维度下的初始默认值。 */
export function resolveTypedDefault(paramSpec: TypedMathParamSpec | undefined, info: TypedMathParamInfo): number | number[] {
  const def = paramSpec?.default
  if (def !== undefined) {
    if (typeof def === 'function') return def(info)
    if (def === 'identity') return matrixIdentity(matrixSize(info.type) ?? 2)
    if (def === 'unit' || def === 'unit1') {
      const count = laneCount(info.type)
      if (count === 1) return def === 'unit' ? (info.scalar === 'scalar' ? -0.5 : 1) : 2
      return unit(count as Width, def === 'unit1' ? 1 : 0)
    }
    return def
  }
  const matDim = matrixSize(info.type)
  if (matDim) return matrixIdentity(matDim)
  switch (info.scalar) {
    case 'int':
      return paramSpec?.i32 ?? (info.key === 'a' ? -19 : 3)
    case 'uint':
      return paramSpec?.u32 ?? (info.key === 'a' ? 19 : 3)
    case 'bool':
      return paramSpec?.bool ?? (info.key === 'a' ? 1 : 0)
    default:
      return paramSpec?.f32 ?? 1
  }
}

/** 根据运算名与原始分组将数学节点归入运算库弹窗的标准分类。 */
export function libraryCategory(name: string, origin: string, kind: string): string {
  if (origin === packingMathGroup) return origin
  if (origin === matrixMathGroup) return origin
  if (
    [
      'sin',
      'cos',
      'tan',
      'asin',
      'acos',
      'atan',
      'atan2',
      'sinh',
      'cosh',
      'tanh',
      'asinh',
      'acosh',
      'atanh',
      'radians',
      'degrees',
    ].includes(name)
  )
    return '三角与角度'
  if (['exp', 'exp2', 'log', 'log2', 'pow', 'sqrt', 'inverseSqrt'].includes(name)) return '指数与对数'
  if (['clamp', 'min', 'max', 'mix', 'saturate', 'step', 'smoothstep'].includes(name)) return '范围与插值'
  if (
    ['ceil', 'floor', 'trunc', 'round', 'fract', 'ldexp', 'quantizeToF16'].includes(name) ||
    /^(frexp|modf)/.test(name)
  )
    return '取整与分解'
  if (
    ['==', '!=', '<', '<=', '>', '>=', '!', '&&', '||', 'select', 'all', 'any'].includes(name) ||
    (kind.includes('Bool') && ['&', '|'].includes(name))
  )
    return '比较与逻辑'
  if (['&', '|', '~', '^', '<<', '>>'].includes(name) || /Bit|Zeros|dot4/.test(name)) return '整数与位运算'
  if (
    ['dot', 'length', 'distance', 'cross', 'normalize', 'reflect', 'refract', 'faceForward', 'Index'].includes(name)
  )
    return '向量与几何'
  if (
    /^(vec|mat|[iuf]32|bool|bitcast|cast|splat|value)/i.test(name) ||
    /^(cast|bitcast|splat|value)/.test(kind.replace(/^wgsl\./, ''))
  )
    return '构造与转换'
  return '算术'
}
