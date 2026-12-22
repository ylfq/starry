/**
 * WGSL 数学基础类型定义、维度/通道查询、构造辅助与分量校验。
 * 数学端口的内部类型名同时作为节点图文档的持久化标识：
 * `uv` 对应二维浮点向量 `vec2<f32>`，`color` 对应三维浮点向量 `vec3<f32>`。
 */

/** 支持的向量宽度与方阵阶数常量（2、3、4）。 */
const widths = [2, 3, 4] as const
/** 向量维度或方阵阶数字面量联合类型（`2 | 3 | 4`）。 */
export type Width = (typeof widths)[number]
/** WGSL 泛型维度取值（1 表示标量，2/3/4 表示向量或方阵维数）。 */
export type GenWidth = 1 | Width

/** 支持的基础标量类型列表（f32、i32、u32、bool）。 */
export const scalarTypes = ['scalar', 'int', 'uint', 'bool'] as const
/** 基础标量类型名联合（`'scalar' | 'int' | 'uint' | 'bool'`）。 */
export type ScalarType = (typeof scalarTypes)[number]

/** 按标量族与宽度索引的具体向量类型表。 */
export const vectorTypes = {
  scalar: { 2: 'uv', 3: 'color', 4: 'vec4' },
  int: { 2: 'ivec2', 3: 'ivec3', 4: 'ivec4' },
  uint: { 2: 'uvec2', 3: 'uvec3', 4: 'uvec4' },
  bool: { 2: 'bvec2', 3: 'bvec3', 4: 'bvec4' },
} as const satisfies Record<ScalarType, Record<Width, string>>

/** 方阵类型表（2×2、3×3、4×4），与 Three.js TSL / WGSL 原生浮点方阵一一对应。 */
export const matrixTypes = {
  2: 'mat2',
  3: 'mat3',
  4: 'mat4',
} as const satisfies Record<Width, string>

/** 全部 12 种具体向量类型联合（覆盖 `f32`/`i32`/`u32`/`bool` × 2~4 维）。 */
export type VectorType = (typeof vectorTypes)[ScalarType][Width]
/** 全部 3 种具体浮点方阵类型联合（`mat2` / `mat3` / `mat4`）。 */
export type MatrixType = (typeof matrixTypes)[Width]
/** 繁星（Starry）支持的全部 19 种具体 WGSL 数学端口类型联合。 */
export type MathType = ScalarType | VectorType | MatrixType

/** 内部标量类型到 WGSL 关键字的映射表。 */
export const scalarWgsl: Record<ScalarType, string> = {
  scalar: 'f32',
  int: 'i32',
  uint: 'u32',
  bool: 'bool',
}

/** 向量分量名称序列（最多四维）。 */
export const components = ['x', 'y', 'z', 'w'] as const
/** 通用位置参数键序列（最多四个位置输入）。 */
export const argumentKeys = ['a', 'b', 'c', 'd'] as const

/** 单个数学运算输入实参描述；标量按单元素数组存储，矩阵按列主序展开。 */
export interface MathInput {
  key: string
  label: string
  type: MathType
  defaults: number[]
  description?: string | undefined
}

/** 可复用的原生 WGSL 辅助函数描述符（编译为 Three.js FunctionNode 并按依赖图去重引入）。 */
export interface WgslHelper {
  readonly code: string
  readonly includes?: readonly WgslHelper[] | undefined
}

/** 数学运算的 WGSL 代码形态与依赖配置。 */
export interface MathOptions {
  description?: string | undefined
  /** 为真时 `wgsl` 字段是包含 `return` 的函数体，否则为单条返回表达式。 */
  wgslBody?: boolean | undefined
  /** 当前运算依赖的标准 WGSL 辅助函数列表。 */
  wgslIncludes?: readonly WgslHelper[] | undefined
}

/** 单条已单态化的数学运算规格，用于生成 WGSL 函数并作为缓存标识。 */
export interface MathSpec extends MathOptions {
  id: string
  label: string
  name: string
  group: string
  inputs: MathInput[]
  output: MathType
  wgsl: string
}

/** 从方阵类型表反向建立阶数查找表，避免反复解析字符串。 */
const matrixSizes = new Map<MathType, Width>()
for (const size of widths) matrixSizes.set(matrixTypes[size], size)

/** 若 `type` 为方阵类型则返回阶数（2/3/4），否则返回 `null`。 */
export function matrixSize(type: MathType): Width | null {
  return matrixSizes.get(type) ?? null
}

/** 判断 `type` 是否为标量类型（`scalar` / `int` / `uint` / `bool`）。 */
export function isScalarType(type: MathType): type is ScalarType {
  return scalarTypes.some(scalar => scalar === type)
}

/** 返回类型包含的标量通道总数（标量为 1，向量为 N，方阵为 N×N）。 */
export function laneCount(type: MathType): number {
  const size = matrixSize(type)
  if (size) return size * size
  if (type === 'uv') return 2
  if (type === 'color') return 3
  return type.includes('vec') ? Number(type.at(-1)) : 1
}

/** 提取任意数学类型底层元素的标量族（方阵元素恒为 `scalar`/`f32`）。 */
export function laneType(type: MathType): ScalarType {
  if (type === 'int' || type.startsWith('ivec')) return 'int'
  if (type === 'uint' || type.startsWith('uvec')) return 'uint'
  if (type === 'bool' || type.startsWith('bvec')) return 'bool'
  return 'scalar'
}

/** 统一生成 WGSL 声明与编辑器签名展示的类型名称（如 `vec3<f32>`、`mat3x3<f32>`）。 */
export function typeName(type: MathType): string {
  const size = matrixSize(type)
  if (size) return `mat${size}x${size}<f32>`
  const base = scalarWgsl[laneType(type)]
  const count = laneCount(type)
  return count > 1 ? `vec${count}<${base}>` : base
}

/** 由形状、维度与元素标量合成具体 `MathType`。 */
export function makeMathType(shape: 'scalar' | 'vec' | 'mat', dim: GenWidth, scalar: ScalarType): MathType {
  if (shape === 'mat') return matrixTypes[dim as Width]
  if (shape === 'scalar' || dim === 1) return scalar
  return vectorTypes[scalar][dim]
}

/** 构造长度为 `size`、仅第 `index` 位为 1 的标准基单位向量。 */
export function unit(size: Width, index = 0): number[] {
  return Array.from({ length: size }, (_, i) => Number(i === index))
}

/** 按列主序生成 `size × size` 单位方阵的元素数组。 */
export function matrixIdentity(size: Width): number[] {
  return Array.from({ length: size * size }, (_, i) => Number(Math.floor(i / size) === i % size))
}

/** 构造数学输入实参描述符：传入单值时自动广播到全部分量，传入数组时按分量保留。 */
export function arg(
  key: string,
  type: MathType = 'scalar',
  defaults: number | number[] = 0,
  label = key.toUpperCase(),
  description?: string,
): MathInput {
  return {
    key,
    label,
    type,
    defaults: Array.isArray(defaults) ? defaults : Array<number>(laneCount(type)).fill(defaults),
    ...(description !== undefined ? { description } : {}),
  }
}

/** 构造单条已单态化的 `MathSpec` 运算描述符。 */
export function op(
  id: string,
  label: string,
  name: string,
  group: string,
  inputs: MathInput[],
  output: MathType,
  wgsl: string,
  options: MathOptions = {},
): MathSpec {
  return { id, label, name, group, inputs, output, wgsl, ...options }
}

/** 导入或编辑前校验单个分量值是否满足目标类型的数值域约束（布尔值编码为 0 或 1）。 */
export function validLane(value: unknown, type: MathType): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  switch (laneType(type)) {
    case 'bool':
      return value === 0 || value === 1
    case 'int':
      return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
    case 'uint':
      return Number.isInteger(value) && value >= 0 && value <= 4294967295
    default:
      return Number.isFinite(Math.fround(value))
  }
}

/** 编辑参数或切换重载时，将数值分量规范化并钳制到目标标量类型的合法范围内。 */
export function normalizeLane(value: number, type: MathType): number {
  const safe = Number.isFinite(value) ? value : 0
  switch (laneType(type)) {
    case 'bool':
      return safe === 0 ? 0 : 1
    case 'int':
      return Math.max(-2147483648, Math.min(2147483647, Math.trunc(safe)))
    case 'uint':
      return Math.max(0, Math.min(4294967295, Math.trunc(safe)))
    default:
      return Number.isFinite(Math.fround(safe)) ? safe : 0
  }
}
