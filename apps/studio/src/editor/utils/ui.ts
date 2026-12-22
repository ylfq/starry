/**
 * 编辑器通用表单与坐标轴标签 UI 工具函数。
 */

/** 返回向量或矩阵分量的可读轴向标签（向量为 `X/Y/Z/W`，方阵为 `c0.x` 等列主序标识）。 */
export function axisLabel(index: number, matrixCols = 0): string {
  if (matrixCols > 0) {
    const col = Math.floor(index / matrixCols)
    const row = index % matrixCols
    return `c${col}.${'xyzw'[row] ?? row}`
  }
  return 'XYZW'[index] ?? String(index + 1)
}

/** 在文本/数值输入框按下回车时主动失焦以触发 `change`/`blur` 提交流程。 */
export function blurOnEnter(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  const target = event.currentTarget
  if (target instanceof HTMLElement) target.blur()
}
