/**
 * 节点连线三次贝塞尔路径计算工具。
 * 仅依据起止端口坐标生成紧凑、整齐的单段水平切线三次贝塞尔曲线：
 * - 正向连线以水平跨距为主导并设置控制柄上限，使同列多条扇出/扇入连线保持平行整齐，长跨距不过度外凸；
 * - 反向连线收紧横向系数并与正向在 dx = 0 处严格连续，避免产生巨型外甩回环。
 */

/** 二维画布/视口坐标点。 */
export type Point = { readonly x: number; readonly y: number }

/** 世界坐标轴对齐包围盒（供视口裁剪与连线命中检测使用）。 */
export interface WorldBounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/** 单侧水平控制柄上限（世界像素），防止长跨距连线拉出过宽水平平台或大耳朵。 */
const MAX_HANDLE = 150
/** 正向连线水平跨距控制柄系数（标准对称 S 弯，扇出束线严格平行）。 */
const FORWARD_X_RATIO = 0.5
/** 反向连线水平跨距控制柄系数（收紧回环外凸，保持画面紧凑整齐）。 */
const BACKWARD_X_RATIO = 0.35
/** 近垂直连线垂直跨距补偿系数（确保 dx ≈ 0 时依然圆润顺滑）。 */
const VERTICAL_Y_RATIO = 0.28

function fmt(value: number): number {
  return Math.round(value * 100) / 100
}

function computeHandle(output: Point, input: Point): number {
  const dx = input.x - output.x
  const dy = input.y - output.y
  const dist = Math.hypot(dx, dy)
  const xRatio = dx >= 0 ? FORWARD_X_RATIO : BACKWARD_X_RATIO
  return Math.min(
    dist * 0.5,
    MAX_HANDLE,
    Math.max(Math.abs(dx) * xRatio, Math.abs(dy) * VERTICAL_Y_RATIO),
  )
}

/** 计算给定起止点连线三次贝塞尔曲线控制凸包的保守世界包围盒（O(1)，无须构造 SVG 路径）。 */
export function wireBounds(output: Point, input: Point): WorldBounds {
  const handle = computeHandle(output, input)
  const c1x = output.x + handle
  const c2x = input.x - handle
  return {
    minX: Math.min(output.x, input.x, c1x, c2x),
    minY: Math.min(output.y, input.y),
    maxX: Math.max(output.x, input.x, c1x, c2x),
    maxY: Math.max(output.y, input.y),
  }
}

/** 判断两个世界坐标包围盒是否相交。 */
export function boundsIntersect(a: WorldBounds, b: WorldBounds): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY
}

/** 根据输出端口与输入端口的世界坐标，生成紧凑整齐的三次贝塞尔 SVG `d` 路径字符串。 */
export function wirePath(output: Point, input: Point): string {
  const handle = computeHandle(output, input)
  return `M ${fmt(output.x)} ${fmt(output.y)} C ${fmt(output.x + handle)} ${fmt(output.y)}, ${fmt(input.x - handle)} ${fmt(input.y)}, ${fmt(input.x)} ${fmt(input.y)}`
}
