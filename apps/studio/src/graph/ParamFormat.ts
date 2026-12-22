/**
 * 节点参数数值规范化、拖拽规整与反序列化合法性校验工具。
 * 画布内联控件、属性面板与文档反序列化共用同一套参数校验与步进对齐规则。
 */

import { laneCount, normalizeLane, validLane, type ScalarType } from '../math'
import type { Param, ParamValue, RangeParam } from './GraphTypes'

/** 画布与属性面板共用数值提交规则；软范围仅限制滑块可视化范围，允许手动输入超界值。 */
export function normalizeNumber(param: RangeParam, value: number): number | null {
  if (!Number.isFinite(value)) return null
  if (param.softRange) {
    if (!Number.isFinite(Math.fround(value))) return null
  } else {
    const { min, max, step } = param
    const bounded = Math.max(min, Math.min(max, value))
    const snapped = min + Math.round((bounded - min) / step) * step
    // 清除十进制步长在二进制浮点计算中产生的尾差
    value = Number(Math.max(min, Math.min(max, snapped)).toPrecision(15))
  }
  return param.valueType ? normalizeLane(value, param.valueType) : value
}

/** 拖拽数值控件的范围与类型配置快照。 */
export interface ScrubSanitizeSpec {
  label: string
  valueType: ScalarType
  min?: number | undefined
  max?: number | undefined
  step: number
  softRange: boolean
}

/** 按控件类型与范围约束对原始拖拽/键入数值执行规整与合法性校验。 */
export function sanitizeScrubValue(spec: ScrubSanitizeSpec, raw: number): number | null {
  if (!Number.isFinite(raw)) return null
  if (spec.min !== undefined && spec.max !== undefined) {
    return normalizeNumber(
      {
        key: '',
        label: spec.label,
        type: 'range',
        valueType: spec.valueType,
        min: spec.min,
        max: spec.max,
        step: spec.step,
        softRange: spec.softRange,
      },
      raw,
    )
  }
  if (!Number.isFinite(Math.fround(raw))) return null
  return normalizeLane(raw, spec.valueType)
}

/** 校验任意反序列化值是否满足指定参数定义的类型与范围约束。 */
export function isValidParamValue(param: Param, value: unknown): value is ParamValue {
  switch (param.type) {
    case 'color':
      return typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value)
    case 'tuple':
      return (
        Array.isArray(value) &&
        value.length === laneCount(param.valueType) &&
        value.every(lane => validLane(lane, param.valueType))
      )
    case 'range':
      return (
        validLane(value, param.valueType ?? 'scalar') &&
        (param.softRange === true || (value >= param.min && value <= param.max))
      )
    case 'enum':
      return typeof value === 'string' && param.options.some(opt => opt.value === value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'asset':
      return typeof value === 'string' && value.length > 0 && value.length <= 128
    case 'string':
      return typeof value === 'string' && value.length <= (param.maxLength ?? 64)
  }
}
