/**
 * 通用类型领域的规则声明契约。
 * 宿主编辑器通过实现 `TypeDomainSpec` 向 `@starry/type-solver` 注入全部领域知识
 * （如 WGSL、DSP 音频、图像合成或数据流），求解内核本身不内置任何领域假设。
 */

import type { AxisExpr, ConcreteBindings, FailureKind, GenericClause, TypeExpr, TypeId, VarEnv } from '../ast/TypeAst'

/** 单个正交离散轴声明（最多 31 个取值）。 */
export interface AxisSpec {
  readonly name: string
  /** 有序取值内部名（下标 0..count-1 对应 bit 0..count-1）。 */
  readonly values: readonly string[]
  /** 每个取值对外展示的文本（缺省时同 `values`）。 */
  readonly labels?: readonly string[] | undefined
  /** DSL 中可识别的取值关键字到单置位掩码的映射（例如 `{ f32: 1, i32: 2 }`）。 */
  readonly keywords?: Readonly<Record<string, number>> | undefined
  /** DSL 中可识别的集合别名到多置位掩码的映射（例如 `{ Num: 0b0111, Dim: 0b1110 }`）。 */
  readonly aliases?: Readonly<Record<string, number>> | undefined
  /** 无 `extends` 约束时，默认归属到该轴的泛型参数名集合（例如 `['N', 'D']`）。 */
  readonly defaultParamNames?: readonly string[] | undefined
  /** 无 `extends` 约束时的默认初始位掩码（缺省为全轴掩码）。 */
  readonly defaultMask?: number | undefined
  /** 是否允许数字字面量（如 `1 | 2 | 3 | 4`）映射到该轴取值。 */
  readonly parseNumericValue?: ((n: number) => number | null) | undefined
  /** 该轴交集为空时的失败分类规则（默认按轴名归类或由回调精细区分形状/维度冲突）。 */
  readonly classifyMismatch?: ((maskA: number, maskB: number) => FailureKind) | undefined
  /** 格式化多置位掩码为简短别名或联合文本（如 `Num`、`2 | 3 | 4`）。 */
  readonly formatMask?: ((mask: number) => string) | undefined
  /** 格式化单个取值下标为可读文本。 */
  readonly formatValue?: ((valueIndex: number) => string) | undefined
  /** 格式化掩码为面向用户的集合描述（用于悬浮提示）。 */
  readonly describeMask?: ((mask: number) => string) | undefined
}

/** 语法构造器声明（将 DSL 语法形式映射到通用 `(family, axes, guards)` 产品类型）。 */
export interface ConstructorSpec {
  readonly name: string
  /** 所属类型族编号：同族产品类型按轴求交，异族报 `SHAPE_MISMATCH`。 */
  readonly family: number
  /** 对每条轴施加的静态护栏位掩码（长度 === `axes.length`）。 */
  readonly fixedGuards: readonly number[]
  /**
   * 省略某些轴时的默认常量下标（长度 === `axes.length`，`-1` 表示由尖括号参数提供）。
   * 例如 `mat<N>` 省略标量轴时固化为 `f32` 下标 `0`。
   */
  readonly fixedAxisValues: readonly number[]
  /**
   * 语法形态：
   * - `bare`：作为裸标量/裸轴值构造器（无尖括号，用于 `f32`、`T`、`Num`）
   * - `shorthand`：零参关键字简写（如 `mat2`、`mat3`、`mat4`）
   * - `generic`：尖括号参数构造器（如 `vec<N, T>`、`gen<N, T>`、`mat<N>`、`vec2<T>`）
   */
  readonly syntax: 'bare' | 'shorthand' | 'generic'
  /** `generic` 形态下，尖括号内按顺序期望解析的轴下标列表。 */
  readonly argAxes?: readonly number[] | undefined
  /** `generic` 形态下，最后一个参数是否可选及其允许的固定常量值校验（如 `mat<N, f32>`）。 */
  readonly optionalTrailingConstAxis?: { readonly axis: number; readonly allowedMask: number; readonly errorMessage: string } | undefined
  /** 在联合类型单态化选主分支时的优先级（值越大越优先，例如 `mat(3) > vec(2) > gen(1) > scalar(0)`）。 */
  readonly unionPriority: number
}

/** 隐式转换判定结果（仅在 `compileDomain` 启动期遍历 $K \times K$ 次以生成查找表）。 */
export interface ConversionEval {
  readonly ok: boolean
  readonly exact: boolean
  /** 隐式转换总代价（精确匹配为 0；非精确转换越大越不优先）。 */
  readonly penalty: number
}

/** 变长 `Tuple` 端口的命名与长度映射策略。 */
export interface VariadicPortPolicy {
  /** 变长元组长度依赖的轴下标（例如 WGSL 维度轴 `0`）。 */
  readonly dimAxis: number
  /** 变长元组长度合法位掩码限制（例如向量/方阵维度 `2 | 3 | 4`）。 */
  readonly validDimMask: number
  /** 轴取值下标对应的实际展开端口个数（如 `0 -> 1, 1 -> 2, 2 -> 3, 3 -> 4`）。 */
  readonly axisIndexToCount: (valueIndex: number) => number
  /** 根据最少需要的端口个数返回满足 `count >= minCount` 的维度轴位掩码。 */
  readonly minCountMask: (minCount: number) => number
  /** 端口键映射到 0-based 通道下标；不匹配返回 `-1`。 */
  readonly keyToIndex: (key: string, direction: 'in' | 'out', elem: TypeExpr) => number
  /** 0-based 通道下标映射到端口键。 */
  readonly indexToKey: (index: number, direction: 'in' | 'out', elem: TypeExpr) => string
}

/** 节点入边合一完成后触发的可选领域专属收窄上下文。 */
export interface PostUnifyClauseContext<TConcrete extends string> {
  readonly clause: GenericClause
  readonly env: VarEnv
  /** 当前节点所有已连线输入端口的确定具体类型。 */
  readonly concreteInputs: ReadonlyMap<string, TConcrete>
  readonly concreteInputIds: ReadonlyMap<string, TypeId>
}

/** 领域专属后置收窄钩子的返回结果。 */
export type PostUnifyClauseResult =
  | { readonly action: 'keep' }
  | { readonly action: 'narrow'; readonly env: VarEnv }
  | { readonly action: 'reject'; readonly code: FailureKind; readonly message: string }

/** 端口实例对（键 + 具体类型）。 */
export interface ConcretePortPair<TConcrete extends string> {
  readonly key?: string | undefined
  readonly type: TConcrete
  readonly typeId: TypeId
  readonly laneIndex?: number | undefined
}

/** 传给 `formatProductExpr` 的轴格式化辅助工具（避免领域回调反向引用外部求解器单例）。 */
export interface ProductFormatHelpers {
  readonly formatAxis: (expr: AxisExpr, env: VarEnv | null) => string
  readonly formatMask: (axisIndex: number, mask: number) => string
}

/** 稳定 `signatureId` 生成上下文。 */
export interface SignatureIdContext<TConcrete extends string> {
  readonly clause: GenericClause
  readonly totalClauses: number
  readonly inputs: readonly ConcretePortPair<TConcrete>[]
  readonly outputs: readonly ConcretePortPair<TConcrete>[]
  readonly pivot: TConcrete | undefined
  readonly style?: string | undefined
}

/** 面向诊断构建的上下文信息。 */
export interface DiagnosticFormatContext<TConcrete extends string> {
  readonly code: FailureKind
  readonly targetLabel?: string | undefined
  readonly portKey: string
  readonly emittedType: TConcrete
  readonly actualText: string
  readonly expectedText: string
}

/** 完整的领域类型规则声明契约。 */
export interface TypeDomainSpec<TConcrete extends string = string> {
  readonly id: string
  readonly axes: readonly AxisSpec[]
  /** 当泛型参数未声明 `extends` 且未命中任何 `defaultParamNames` 时回退归属的轴下标。 */
  readonly defaultFallbackAxis: number
  /** 可作为裸值类型（无需构造器包裹）引用的轴下标（缺省 `-1` 表示不支持）。 */
  readonly bareValueAxis?: number | undefined
  /** 裸值类型对应的构造器名称（当 `bareValueAxis >= 0` 时必填）。 */
  readonly bareValueCtor?: string | undefined
  readonly constructors: readonly ConstructorSpec[]
  /** 省略参数名时自动分配的默认位置参数键序列（例如 `['a', 'b', 'c', 'd']`）。 */
  readonly defaultArgKeys?: readonly string[] | undefined

  /** 领域内全部有限具体类型列表（启动期自动映射为连续整数 `TypeId = 0..K-1`）。 */
  readonly concreteTypes: readonly TConcrete[]
  /** 具体类型拆解为 `(family, axisValueIndices)`，长度 === `axes.length`。 */
  readonly encodeConcrete: (type: TConcrete) => { readonly family: number; readonly axisValues: readonly number[] }
  /** `(family, axisValueIndices)` 还原为具体类型。 */
  readonly decodeConcrete: (family: number, axisValues: readonly number[]) => TConcrete

  /** 隐式转换评估规则（启动期遍历 $K \times K$ 预编译为平铺 TypedArray 查找表）。 */
  readonly evaluateConversion: (from: TConcrete, to: TConcrete) => ConversionEval
  /** 构造源具体类型在前向合一阶段的隐式可达 `TypeExpr`（启动期预缓存 $K$ 份）。 */
  readonly buildImplicitExpr: (type: TConcrete) => TypeExpr

  /** 候选偏好结构距离（启动期预编译为 $K \times K$ `Uint8Array` 查找表）。 */
  readonly preferenceDistance?: ((candidate: TConcrete, preferred: TConcrete) => number) | undefined
  /** 静态平局打破权重（启动期预编译为长度 $K$ 的 `Float32Array`）。 */
  readonly tieBreakWeight?: ((type: TConcrete) => number) | undefined

  /** 候选评分权重常量（默认值贴合经典三层词典序权重）。 */
  readonly scoring?: {
    readonly exactPreferredBonus: number
    readonly distanceMultiplier: number
    readonly preferredFirstBonus: number
    readonly clauseIndexWeight: number
  } | undefined

  /** 失败原因具体度排序（值越大越具诊断价值）。 */
  readonly failureRank?: Readonly<Record<FailureKind, number>> | undefined

  /** 可选变长 `Tuple` 端口策略。 */
  readonly variadic?: VariadicPortPolicy | undefined

  /** 可选：解析期为每条泛型子句打整数位标，供后置守卫 $O(1)$ 门控。 */
  readonly classifyClauseFlags?: ((clause: GenericClause) => number) | undefined
  /** 可选：节点全部入边合一后执行的领域专属收窄守卫（如 WGSL 全标量输入守卫）。 */
  readonly postUnifyGuard?: {
    readonly triggerFlags: number
    readonly apply: (ctx: PostUnifyClauseContext<TConcrete>) => PostUnifyClauseResult
  } | undefined

  /** 格式化具体类型名称（如 `vec3<f32>`）。 */
  readonly formatConcrete: (type: TConcrete) => string
  /** 格式化产品类型表达式（用于未绑定签名展示与环境收窄后诊断展示）。 */
  readonly formatProductExpr: (
    expr: Extract<TypeExpr, { kind: 'product' }>,
    env: VarEnv | null,
    helpers: ProductFormatHelpers,
    clause?: GenericClause,
  ) => string
  /** 提取单态化绑定的代表主类型（`pivot`），供偏好距离与稳定签名 ID 使用。 */
  readonly computePivot?: (
    clause: GenericClause,
    bindings: ConcreteBindings,
    inputs: readonly ConcretePortPair<TConcrete>[],
    outputs: readonly ConcretePortPair<TConcrete>[],
    evaluateExpr: (expr: TypeExpr, bindings: ConcreteBindings) => TConcrete,
  ) => TConcrete | undefined
  /** 构造持久化兼容的稳定 `signatureId`。 */
  readonly canonicalSignatureId?: (ctx: SignatureIdContext<TConcrete>) => string
  /** 构造面向用户的本地化冲突诊断消息。 */
  readonly formatForwardDiagnostic?: (ctx: DiagnosticFormatContext<TConcrete>) => string
  /** 构造基础结构错误（环路、重复输入等）的本地化文案。 */
  readonly messages?: {
    readonly duplicateNode?: (id: string) => string
    readonly missingNode?: string
    readonly duplicateInput?: (inputKey: string) => string
    readonly cycle?: string
    readonly noValidSignature?: (id: string) => string
    readonly missingSourceOutput?: (outputKey: string | undefined) => string
    readonly noMatchingCandidate?: (id: string) => string
  } | undefined
}
