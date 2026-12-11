/**
 * 数学节点分组常量、强调色与位打包/解包 WGSL 代码片段生成工具。
 */

/** 标量数学分组名称。 */
export const scalarMathGroup = '标量数学'
/** 常用快捷数学分组名称。 */
export const shortcutMathGroup = '数学'
/** 快捷数学节点标题栏默认强调色。 */
export const shortcutMathColor = '#a9a0c9'
/** 整数与位运算分组名称。 */
export const bitMathGroup = '整数与位运算'
/** 向量运算分组名称。 */
export const vectorMathGroup = '向量运算'
/** 矩阵运算分组名称。 */
export const matrixMathGroup = '矩阵运算'
/** 打包与解包分组名称。 */
export const packingMathGroup = '打包与解包'
/** 比较与逻辑分组名称。 */
export const logicMathGroup = '比较与逻辑'

/** 生成将多个 `bits` 位无符号整数片段按顺序左移并按位或拼接为单个 `u32` 的 WGSL 表达式。 */
export function shaderPack(parts: string[], bits: number): string {
  return parts.map((v, i) => `((${v} & ${2 ** bits - 1}u) << ${i * bits}u)`).join(' | ')
}

/**
 * 生成从 `u32` 参数 `a` 中提取第 `i` 个 `bits` 位分量的 WGSL 表达式。
 * 当 `signed` 为真时，通过异或符号位并减去偏移量完成补码符号扩展。
 */
export function shaderPart(i: number, bits: number, signed: boolean): string {
  const value = `((a >> ${i * bits}u) & ${2 ** bits - 1}u)`
  if (!signed) return value
  const sign = 2 ** (bits - 1)
  return `(i32(${value} ^ ${sign}u) - ${sign})`
}
