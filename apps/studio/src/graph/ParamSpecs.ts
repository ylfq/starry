/**
 * 节点参数规格声明 DSL（范围滑块、软范围标量、颜色选择器、向量/矩阵元组、离散枚举、布尔开关与贴图资产）与参数值拷贝辅助。
 */

import type { MathType, MatrixType, VectorType } from '../math'
import type {
  AssetParam,
  BooleanParam,
  ColorParam,
  EnumControlStyle,
  EnumOption,
  EnumParam,
  Param,
  ParamValue,
  RangeParam,
  StringParam,
  TupleParam,
} from './GraphTypes'

/** 带初始默认值的节点参数定义规格。 */
export type ParamSpec =
  | (RangeParam & { default: number })
  | (ColorParam & { default: string })
  | (TupleParam & { default: number[] })
  | (EnumParam & { default: string })
  | (BooleanParam & { default: boolean })
  | (AssetParam & { default: string })
  | (StringParam & { default: string })

/** 声明数值范围参数（支持自定义步长、标量类型、软范围与分组/端口选项）。 */
export const rangeParam = (
  key: string,
  label: string,
  initial: number,
  min: number,
  max: number,
  step = 0.01,
  options?: Pick<
    RangeParam,
    'valueType' | 'softRange' | 'description' | 'section' | 'port' | 'compileTime' | 'compileOnNonZero'
  >,
): ParamSpec => ({
  key,
  label,
  type: 'range',
  min,
  max,
  step,
  ...options,
  default: initial,
})

/** 声明默认开启软范围的通用浮点标量参数（步长 0.01）。 */
export const scalarParam = (
  key: string,
  label: string,
  initial: number,
  min = -10,
  max = 10,
  description?: string,
  extra?: Pick<RangeParam, 'section' | 'port' | 'compileTime'>,
): ParamSpec => rangeParam(key, label, initial, min, max, 0.01, { softRange: true, description, ...extra })

/** 声明 RGB 十六进制颜色参数（如 `#ffaa33`）。 */
export const colorParam = (
  key: string,
  label: string,
  initial: string,
  description?: string,
  extra?: Pick<ColorParam, 'section' | 'port' | 'compileTime'>,
): ParamSpec => ({
  key,
  label,
  type: 'color',
  ...(description !== undefined ? { description } : {}),
  ...extra,
  default: initial,
})

/** 声明向量或方阵分量元组参数。 */
export const tupleParam = (
  key: string,
  label: string,
  valueType: VectorType | MatrixType,
  initial: number[],
  description?: string,
  extra?: Pick<TupleParam, 'section' | 'port' | 'compileTime'>,
): ParamSpec => ({
  key,
  label,
  type: 'tuple',
  valueType,
  ...(description !== undefined ? { description } : {}),
  ...extra,
  default: initial,
})

/** 声明非连线离散枚举配置参数（默认 `port: false, compileTime: true`；支持通过 `control` / `inlineStyle` 配置下拉选择或横向排列菜单）。 */
export const enumParam = (
  key: string,
  label: string,
  initial: string,
  options: readonly EnumOption[],
  extra?: Pick<EnumParam, 'description' | 'section' | 'control' | 'inlineStyle' | 'segmented' | 'compileTime' | 'inline'>,
): ParamSpec => ({
  key,
  label,
  type: 'enum',
  options,
  port: false,
  compileTime: extra?.compileTime ?? true,
  ...(extra?.description !== undefined ? { description: extra.description } : {}),
  ...(extra?.section !== undefined ? { section: extra.section } : {}),
  ...(extra?.control !== undefined ? { control: extra.control } : {}),
  ...(extra?.inlineStyle !== undefined ? { inlineStyle: extra.inlineStyle } : {}),
  ...(extra?.segmented !== undefined ? { segmented: extra.segmented } : {}),
  ...(extra?.inline !== undefined ? { inline: extra.inline } : {}),
  default: initial,
})

/** 解析离散枚举选择器在属性面板或画布节点内联行的生效展示形态（`'select'` 下拉选择 / `'segmented'` 横向排列菜单）。 */
export function resolveEnumControlStyle(
  param: Pick<EnumParam, 'control' | 'inlineStyle' | 'segmented'>,
  target: 'inspector' | 'inline',
): EnumControlStyle {
  if (target === 'inline' && param.inlineStyle) return param.inlineStyle
  if (param.control) return param.control
  return param.segmented ? 'segmented' : 'select'
}

/** 声明非连线布尔开关配置参数（默认 `port: false, compileTime: true`；设 `inline: true` 可在画布节点卡片上直接展示与切换）。 */
export const booleanParam = (
  key: string,
  label: string,
  initial: boolean,
  extra?: Pick<BooleanParam, 'description' | 'section' | 'compileTime' | 'inline'>,
): ParamSpec => ({
  key,
  label,
  type: 'boolean',
  port: false,
  compileTime: extra?.compileTime ?? true,
  ...(extra?.description !== undefined ? { description: extra.description } : {}),
  ...(extra?.section !== undefined ? { section: extra.section } : {}),
  ...(extra?.inline !== undefined ? { inline: extra.inline } : {}),
  default: initial,
})

/** 声明非连线贴图资产引用参数（默认 `port: false, compileTime: true`）。 */
export const assetParam = (
  key: string,
  label: string,
  initial = 'builtin:checker',
  extra?: Pick<AssetParam, 'description' | 'section'>,
): ParamSpec => ({
  key,
  label,
  type: 'asset',
  port: false,
  compileTime: true,
  ...(extra?.description !== undefined ? { description: extra.description } : {}),
  ...(extra?.section !== undefined ? { section: extra.section } : {}),
  default: initial,
})

/** 声明非连线文本或着色器变量标识符参数（默认 `port: false, compileTime: true`）。 */
export const stringParam = (
  key: string,
  label: string,
  initial: string,
  extra?: Pick<StringParam, 'description' | 'section' | 'placeholder' | 'maxLength' | 'identifier' | 'compileTime'>,
): ParamSpec => ({
  key,
  label,
  type: 'string',
  port: false,
  compileTime: extra?.compileTime ?? true,
  maxLength: extra?.maxLength ?? 48,
  ...(extra?.description !== undefined ? { description: extra.description } : {}),
  ...(extra?.section !== undefined ? { section: extra.section } : {}),
  ...(extra?.placeholder !== undefined ? { placeholder: extra.placeholder } : {}),
  ...(extra?.identifier !== undefined ? { identifier: extra.identifier } : {}),
  default: initial,
})

/** 判断参数是否需要映射为可连线的数学输入端口。 */
export function isPortParam<T extends Param>(param: T): param is Extract<T, RangeParam | ColorParam | TupleParam> {
  return param.port !== false && (param.type === 'range' || param.type === 'color' || param.type === 'tuple')
}

/** 由可连线参数声明推导其对应输入端口的 `MathType`。 */
export function paramInputType(param: RangeParam | ColorParam | TupleParam): MathType {
  return param.type === 'color' ? 'color' : (param.valueType ?? 'scalar')
}

/** 深拷贝单个参数值（数组返回新副本，原始标量/字符串/布尔值直接返回）。 */
export function cloneParamValue(value: ParamValue): ParamValue {
  return Array.isArray(value) ? value.slice() : value
}
