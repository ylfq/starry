/**
 * 水平拖拽调参（Scrub）纯数学工具。
 * 封装数值校验规整、不同标量类型与有界/软范围下的拖拽灵敏度换算，以及有界填充条百分比计算。
 */

import { normalizeLane, type ScalarType } from '../math'
import { normalizeNumber } from './ParameterFormat'

/** 拖拽数值控件的范围与类型配置快照。 */
export interface ScrubSpec {
  label: string
  valueType: ScalarType
  min?: number | undefined
  max?: number | undefined
  step: number
  softRange: boolean
}

/** 按控件类型与范围约束对原始输入值执行规整与合法性校验。 */
export function sanitizeScrubValue(spec: ScrubSpec, raw: number): number | null {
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

/** 根据水平拖拽位移（像素）、控件宽度与精细调节键（Shift）计算增量。 */
export function computeScrubDelta(spec: ScrubSpec, dx: number, barWidth: number, fine: boolean): number {
  const scale = fine ? 0.1 : 1
  if (spec.valueType === 'bool') {
    const stepPx = 24 / scale
    return Math.round(dx / stepPx)
  }
  const effectiveWidth = Math.max(120, barWidth)
  if (!spec.softRange && spec.min !== undefined && spec.max !== undefined && spec.max > spec.min) {
    // 有界范围按控件实际宽度 1:1 映射进度条，使拖动距离与填充边缘保持同步
    return (dx / effectiveWidth) * (spec.max - spec.min) * scale
  }
  if (spec.valueType === 'int' || spec.valueType === 'uint') {
    const pxPerStep = 8 / scale
    return Math.round(dx / pxPerStep) * Math.max(1, Math.round(spec.step))
  }
  let perPx: number
  if (spec.step >= 1) {
    const span = spec.min !== undefined && spec.max !== undefined ? spec.max - spec.min : 100
    perPx = span >= 200 ? 0.5 : 0.25
  } else {
    perPx = 0.01
  }
  return dx * perPx * scale
}

/** 计算水平拖拽后的规范化目标值（浮点规整为两位小数并消除 `-0`）。 */
export function computeScrubbedValue(
  spec: ScrubSpec,
  startValue: number,
  dx: number,
  barWidth: number,
  fine: boolean,
): number | null {
  const raw = startValue + computeScrubDelta(spec, dx, barWidth, fine)
  if (!Number.isFinite(raw)) return null
  const isFloat = spec.valueType === 'scalar'
  if (isFloat && spec.softRange) {
    const rounded = Number(raw.toFixed(2))
    const clean = Object.is(rounded, -0) ? 0 : rounded
    return sanitizeScrubValue(spec, clean)
  }
  const normalized = sanitizeScrubValue(spec, raw)
  if (normalized === null) return null
  if (isFloat) {
    const rounded = Number(normalized.toFixed(2))
    return Object.is(rounded, -0) ? 0 : rounded
  }
  return normalized
}

/** 计算有界数值控件的进度填充宽度百分比字符串；软范围或无效区间返回 `null`。 */
export function computeFillPercent(
  value: number,
  showFill: boolean,
  softRange: boolean,
  min?: number,
  max?: number,
): string | null {
  if (!showFill || softRange || min === undefined || max === undefined || max <= min) return null
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))
  return `${pct}%`
}
