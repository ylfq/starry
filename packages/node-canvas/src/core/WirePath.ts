/**
 * 节点连线三次贝塞尔路径计算工具。
 */

/** 二维画布/视口坐标点。 */
export type Point = { readonly x: number; readonly y: number }

const handleRatio = 0.5
const maxHandleXRatio = 0.8
const minHandle = 40

/** 根据输出端口与输入端口的世界坐标，生成三次贝塞尔 SVG `d` 路径字符串。 */
export function wirePath(output: Point, input: Point): string {
  const dx = input.x - output.x
  const dy = input.y - output.y
  const maxHandle = Math.max(minHandle, Math.abs(dx) * maxHandleXRatio)
  const handle = Math.min(Math.hypot(dx, dy) * handleRatio, maxHandle)
  return `M ${output.x} ${output.y} C ${output.x + handle} ${output.y}, ${input.x - handle} ${input.y}, ${input.x} ${input.y}`
}
