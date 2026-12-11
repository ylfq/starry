/**
 * 通用有限域多轴位掩码类型 AST、位运算原语与紧凑变量域定义。
 * 不包含任何特定着色器或领域关键字；每个离散轴支持最多 31 个取值（适配 32 位有符号整型 SMI 位运算）。
 */

/** 领域具体类型在编译期分配的连续整数编号（0..K-1）。 */
export type TypeId = number

/** 端口合一与校验失败的机器可读原因分类。 */
export type FailureKind = 'PORT_MISSING' | 'SHAPE_MISMATCH' | 'DIM_MISMATCH' | 'SCALAR_MISMATCH'

/** 判断位掩码是否恰好只包含一个置位（即已收敛为唯一取值）。 */
export function isSingleBit(mask: number): boolean {
  return mask !== 0 && (mask & (mask - 1)) === 0
}

/** 将单个轴取值下标（0..30）转换为位掩码。 */
export function indexToBit(index: number): number {
  return 1 << index
}

/** 若位掩码仅含单个置位则返回对应的 0-based 取值下标，否则返回 `-1`。 */
export function singleBitIndex(mask: number): number {
  if (!isSingleBit(mask)) return -1
  return 31 - Math.clz32(mask)
}

/** 返回位掩码中最低置位对应的 0-based 取值下标；掩码为 0 时返回 `-1`。 */
export function firstBitIndex(mask: number): number {
  if (mask === 0) return -1
  return 31 - Math.clz32(mask & -mask)
}

/** 将位掩码按低位到高位顺序展开为 0-based 取值下标数组。 */
export function maskToIndices(mask: number): number[] {
  const out: number[] = []
  let m = mask
  while (m !== 0) {
    const lsb = m & -m
    out.push(31 - Math.clz32(lsb))
    m ^= lsb
  }
  return out
}

/** 构造长度为 `count` 的全置位掩码（`count` 在 1..31 之间）。 */
export function fullAxisMask(count: number): number {
  return count >= 31 ? 0x7fffffff : (1 << count) - 1
}

/** 单个离散轴表达式：具体取值常量、子句参数槽引用或内联位掩码。 */
export type AxisExpr =
  | { readonly kind: 'axisConst'; readonly axis: number; readonly valueIndex: number; readonly bit: number }
  | { readonly kind: 'axisVar'; readonly axis: number; readonly slot: number; readonly name: string }
  | { readonly kind: 'axisMask'; readonly axis: number; readonly mask: number }

/** 通用类型表达式 AST（产品类型、联合类型、变长元组、空输出）。 */
export type TypeExpr =
  | {
      readonly kind: 'product'
      /** 语法构造器标识（如领域注册的 `'scalar'` / `'vec'` / `'gen'` / `'mat'`），供格式化与 UI 配色识别。 */
      readonly ctor: string
      /** 类型族编号：同族产品类型按轴求交，异族直接判形状不匹配。 */
      readonly family: number
      /** 各离散轴上的表达式（长度恒等于 `domain.axes.length`）。 */
      readonly axes: readonly AxisExpr[]
      /** 构造器对各离散轴施加的静态护栏位掩码（长度恒等于 `domain.axes.length`）。 */
      readonly guards: readonly number[]
    }
  | { readonly kind: 'union'; readonly branches: readonly TypeExpr[] }
  | { readonly kind: 'tuple'; readonly dim: AxisExpr; readonly elem: TypeExpr }
  | { readonly kind: 'void' }

/** 泛型子句头部的单个类型参数声明（按连续槽位 `slot = 0..P-1` 索引）。 */
export interface TypeParamDecl {
  readonly slot: number
  readonly name: string
  readonly axis: number
  readonly mask: number
}

/** 泛型子句中的单个输入或输出端口声明。 */
export interface ClausePort {
  readonly key?: string | undefined
  readonly type: TypeExpr
  /** 为真时按 `Tuple<dim, elem>` 展开为多个独立端口。 */
  readonly variadic?: boolean | undefined
}

/** 单条泛型重载子句。 */
export interface GenericClause {
  readonly index: number
  readonly source: string
  readonly typeParams: readonly TypeParamDecl[]
  readonly inputs: readonly ClausePort[]
  readonly outputs: readonly ClausePort[]
  readonly variadicInputs: boolean
  readonly variadicOutputs: boolean
  /** 领域在解析期预标注的位标志，供求解热路径 $O(1)$ 门控专属语义守卫。 */
  readonly flags: number
}

/** 节点完整类型方案（1 至若干条泛型子句，不预展开笛卡尔重载表）。 */
export interface TypeScheme<TConcrete extends string = string> {
  readonly clauses: readonly GenericClause[]
  /** 可选默认优先绑定的主类型（例如兼容历史存档默认首态）。 */
  readonly preferredFirst?: TConcrete | undefined
}

/**
 * 紧凑变量域环境：按参数槽位 `slot` 直接存储剩余合法位掩码。
 * 替代 `Map<string, number>`，在合一热路径上实现零哈希查找与极低拷贝开销。
 */
export type VarEnv = Int32Array

/** 空变量域单例（无泛型参数或常量表达式合一复用）。 */
export const EMPTY_ENV: VarEnv = new Int32Array(0)

/** 浅拷贝紧凑变量域环境。 */
export function cloneEnv(env: VarEnv): VarEnv {
  return env.length === 0 ? EMPTY_ENV : env.slice()
}

/** 按泛型子句的初始类型参数声明构建紧凑变量域环境。 */
export function initClauseEnv(clause: GenericClause): VarEnv {
  const n = clause.typeParams.length
  if (n === 0) return EMPTY_ENV
  const env = new Int32Array(n)
  for (let i = 0; i < n; i++) env[i] = clause.typeParams[i]!.mask
  return env
}

/** 单态化后的具体参数绑定：热路径用 `values[slot]` 索引，调试与工厂回调也可按参数名查询。 */
export interface ConcreteBindings {
  readonly clauseIndex: number
  /** 每个槽位对应的轴取值 0-based 下标。 */
  readonly values: readonly number[]
  /** 槽位参数名到轴取值字符串（`axis.values[idx]`）的只读映射。 */
  readonly named: ReadonlyMap<string, string>
}

/** 生成具体绑定表的稳定缓存键（供按需单态化缓存索引）。 */
export function bindingCacheKey(bindings: ConcreteBindings): string {
  const n = bindings.values.length
  if (n === 0) return String(bindings.clauseIndex)
  let out = String(bindings.clauseIndex)
  for (let i = 0; i < n; i++) out += '|' + bindings.values[i]
  return out
}
