/**
 * 编辑器颜色编码辅助函数（归一化线性/sRGB 浮点分量与 `#rrggbb` 十六进制互转）。
 */

/** 将归一化 `[0, 1]` 的 RGB 三分量转换为 `#rrggbb` 十六进制字符串。 */
export function rgbToHex(r: number, g: number, b: number): string {
  const channel = (v: number): string =>
    Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

/** 将长度至少为 3 的浮点分量数组转换为 `#rrggbb` 十六进制字符串。 */
export function rgbLanesToHex(lanes: readonly number[]): string {
  return rgbToHex(lanes[0] ?? 0, lanes[1] ?? 0, lanes[2] ?? 0)
}
