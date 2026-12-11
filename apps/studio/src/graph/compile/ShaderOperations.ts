/**
 * 节点编译层面向着色器后端的抽象原语接口与拆分多通道输出标记。
 * 除向量/矩阵拆分节点外，所有节点沿整条编译链路直接传递强类型原生值 `T`。
 */

import type { components, MathSpec, MathType, MatrixType, VectorType } from '../../math'

/** 向量分量名称键（`x` / `y` / `z` / `w`）。 */
export type ComponentKey = (typeof components)[number]
/** 二元算术原语函数签名。 */
export type Binary<T> = (a: T | number, b: T | number) => T
/** 一元数学原语函数签名。 */
export type Unary<T> = (a: T | number) => T

/** 内部唯一符号，用于区分多通道拆分输出与普通着色器节点对象。 */
const SPLIT_OUTPUT = Symbol('splitOutput')

/**
 * 拆分节点（向量拆分 / 矩阵拆分 / 多输出噪声）返回的多通道输出包装：
 * - `value` 为完整原生值，供节点缩略图预览与未指定通道的默认连接使用；
 * - `lanes` 按输出端口键索引（如 `x`/`y`/`z`/`w`、`c0`..`c3`、`f1`/`f2`/`cell`）。
 */
export interface SplitOutput<T> {
  readonly [SPLIT_OUTPUT]: true
  readonly value: T
  readonly lanes: Readonly<Record<string, T>>
}

/** 单个节点编译函数的返回值联合类型。 */
export type NodeOutput<T> = T | SplitOutput<T>

/** 构造带内部符号标记的多通道拆分输出对象。 */
export function splitOutput<T>(value: T, lanes: Readonly<Record<string, T>>): SplitOutput<T> {
  return { [SPLIT_OUTPUT]: true, value, lanes }
}

/** 类型守卫：判断节点编译输出是否为 `SplitOutput`。 */
export function isSplitOutput<T>(output: NodeOutput<T>): output is SplitOutput<T> {
  return typeof output === 'object' && output !== null && SPLIT_OUTPUT in output
}

/** 着色器表达式后端必须实现的强类型原语集合（由 `gpu/ExpressionBuilder` 适配到 Three.js TSL）。 */
export interface ShaderOps<T> {
  n: (value: number) => T
  zero: (type: MathType) => T
  let: (value: T) => T
  /** 按合法隐式转换规则转换值类型（`gen<1> -> gen<N>` 及 `f32 / i32 / u32` 互转）。 */
  cast: (value: T, from: MathType, to: MathType) => T
  vec: (type: VectorType, ...components: T[]) => T
  mat: (type: MatrixType, ...elements: T[]) => T
  comp: (vector: T, key: ComponentKey) => T
  col: (matrix: T, index: number) => T
  param: (nodeId: string, key: string, value: number, channel?: number, valueType?: MathType) => T
  math: (operation: MathSpec, args: T[]) => T
  add: Binary<T>
  sub: Binary<T>
  mul: Binary<T>
  div: Binary<T>
  min: Binary<T>
  max: Binary<T>
  pow: Binary<T>
  fract: Unary<T>
  floor: Unary<T>
  abs: Unary<T>
  sin: Unary<T>
  cos: Unary<T>
  sqrt: Unary<T>
}
