/**
 * 通用画布节点卡片几何尺寸与端口锚点计算引擎。
 * 全部卡片宽度与端口数量来自宿主 `NodeRenderMeta`，不含任何硬编码业务节点名。
 */

import type { PortRef } from './GraphModel'
import type { Point } from './WirePath'

/** 可配置的画布卡片几何常量。 */
export interface CanvasLayoutMetrics {
  readonly headerHeight: number
  readonly outputHeight: number
  readonly rowHeight: number
  readonly bottomPadding: number
  readonly previewSize: number
  readonly previewGap: number
}

/** 默认卡片几何指标（与经典节点卡片布局一致）。 */
export const DEFAULT_LAYOUT_METRICS: CanvasLayoutMetrics = {
  headerHeight: 44,
  outputHeight: 24,
  rowHeight: 27,
  bottomPadding: 7,
  previewSize: 112,
  previewGap: 12,
}

/** 中继点（knot）节点在世界坐标系中的直径（px）。 */
export const KNOT_DIAMETER = 14

/** 参与布局计算的节点最小视图形状。 */
export interface LayoutNodeShape {
  readonly shape?: 'card' | 'knot' | undefined
  readonly width: number
  readonly outputs: readonly { readonly key?: string | undefined }[]
  readonly inputs: readonly { readonly key: string }[]
}

/** 计算输入端口区域的起始垂直偏移。 */
export function portsStartY(outputCount: number, metrics: CanvasLayoutMetrics = DEFAULT_LAYOUT_METRICS): number {
  return metrics.headerHeight + outputCount * metrics.outputHeight
}

/** 根据输出/输入行数计算常规节点卡片的完整世界高度。 */
export function cardHeightFromCounts(
  outputCount: number,
  inputCount: number,
  metrics: CanvasLayoutMetrics = DEFAULT_LAYOUT_METRICS,
): number {
  return portsStartY(outputCount, metrics) + inputCount * metrics.rowHeight + metrics.bottomPadding
}

/** 根据节点形状（常规卡片或 14px 中继圆点）计算世界宽高。 */
export function nodeDimensions(
  shape: LayoutNodeShape | undefined,
  metrics: CanvasLayoutMetrics = DEFAULT_LAYOUT_METRICS,
): { readonly width: number; readonly height: number } {
  if (!shape) return { width: 200, height: cardHeightFromCounts(0, 0, metrics) }
  if (shape.shape === 'knot') {
    return { width: KNOT_DIAMETER, height: KNOT_DIAMETER }
  }
  return {
    width: shape.width,
    height: cardHeightFromCounts(shape.outputs.length, shape.inputs.length, metrics),
  }
}

/** 计算节点卡片上方居中预览框的左上角世界坐标。 */
export function previewBoxPosition(
  cardWidth: number,
  point: Point,
  previewSize = DEFAULT_LAYOUT_METRICS.previewSize,
  previewGap = DEFAULT_LAYOUT_METRICS.previewGap,
): Point {
  return {
    x: point.x + (cardWidth - previewSize) / 2,
    y: point.y - previewGap - previewSize,
  }
}

/** 计算节点指定输入或输出端口圆点在世界坐标系中的中心锚点（支持卡片与中继圆点两种形态）。 */
export function computePortAnchor(
  shape: LayoutNodeShape,
  point: Point,
  port: PortRef,
  metrics: CanvasLayoutMetrics = DEFAULT_LAYOUT_METRICS,
): Point {
  if (shape.shape === 'knot') {
    const midY = point.y + KNOT_DIAMETER * 0.5
    return port.input === undefined
      ? { x: point.x + KNOT_DIAMETER, y: midY }
      : { x: point.x, y: midY }
  }
  if (port.input === undefined) {
    const index = shape.outputs.findIndex(output => output.key === port.output)
    return {
      x: point.x + shape.width,
      y: point.y + metrics.headerHeight + metrics.outputHeight * (Math.max(0, index) + 0.5),
    }
  }
  const index = shape.inputs.findIndex(input => input.key === port.input)
  return {
    x: point.x,
    y: point.y + portsStartY(shape.outputs.length, metrics) + metrics.rowHeight * (Math.max(0, index) + 0.5),
  }
}
