/**
 * 节点参数规格声明 DSL（范围滑块、软范围标量、颜色选择器、向量/矩阵元组）与参数值拷贝辅助。
 */

import type { MathType, MatrixType, VectorType } from '../math'
import type { ColorParam, Param, ParamValue, RangeParam, TupleParam } from './GraphTypes'

/** 带初始默认值的节点参数定义规格。 */
export type ParamSpec =
  | (RangeParam & { default: number })
  | (ColorParam & { default: string })
  | (TupleParam & { default: number[] })

/** 声明数值范围参数（支持自定义步长、标量类型与软范围选项）。 */
export const rangeParam = (
  key: string,
  label: string,
  initial: number,
  min: number,
  max: number,
  step = 0.01,
  options?: Pick<RangeParam, 'valueType' | 'softRange' | 'description'>,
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
): ParamSpec => rangeParam(key, label, initial, min, max, 0.01, { softRange: true, description })

/** 声明 RGB 十六进制颜色参数（如 `#ffaa33`）。 */
export const colorParam = (key: string, label: string, initial: string, description?: string): ParamSpec => ({
  key,
  label,
  type: 'color',
  ...(description !== undefined ? { description } : {}),
  default: initial,
})

/** 声明向量或方阵分量元组参数。 */
export const tupleParam = (
  key: string,
  label: string,
  valueType: VectorType | MatrixType,
  initial: number[],
  description?: string,
): ParamSpec => ({
  key,
  label,
  type: 'tuple',
  valueType,
  ...(description !== undefined ? { description } : {}),
  default: initial,
})

/** 由参数声明推导其对应输入端口的 `MathType`。 */
export function paramInputType(param: Param): MathType {
  return param.type === 'color' ? 'color' : (param.valueType ?? 'scalar')
}

/** 深拷贝单个参数值（数组返回新副本，原始标量/字符串直接返回）。 */
export function cloneParamValue(value: ParamValue): ParamValue {
  return Array.isArray(value) ? value.slice() : value
}
