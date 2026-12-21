/**
 * 领域类型规则预编译器。
 * 将声明式的 `TypeDomainSpec` 在初始化时一次性编译为紧凑整型查找表（TypedArray LUT），
 * 使求解与候选评分热路径完全脱离字符串解析与堆对象分配。
 */

import {
  fullAxisMask,
  indexToBit,
  type FailureKind,
  type TypeExpr,
  type TypeId,
} from '../ast/TypeAst'
import type { AxisSpec, ConstructorSpec, TypeDomainSpec } from './TypeDomainSpec'

/** 失败原因内部整型编码（与 `FAILURE_KINDS` 下标一致）。 */
export const FAILURE_KINDS: readonly FailureKind[] = [
  'PORT_MISSING',
  'SHAPE_MISMATCH',
  'DIM_MISMATCH',
  'SCALAR_MISMATCH',
]

const FAILURE_TO_CODE: Record<FailureKind, number> = {
  PORT_MISSING: 0,
  SHAPE_MISMATCH: 1,
  DIM_MISMATCH: 2,
  SCALAR_MISMATCH: 3,
}

const DEFAULT_FAILURE_RANK: Readonly<Record<FailureKind, number>> = {
  SCALAR_MISMATCH: 3,
  DIM_MISMATCH: 2,
  SHAPE_MISMATCH: 1,
  PORT_MISSING: 0,
}

const DEFAULT_SCORING = {
  exactPreferredBonus: -500,
  distanceMultiplier: 10,
  preferredFirstBonus: -50,
  clauseIndexWeight: 3,
} as const

/** 预编译后的轴运行时元数据。 */
export interface CompiledAxis {
  readonly index: number
  readonly spec: AxisSpec
  readonly fullMask: number
  readonly defaultMask: number
  /** 关键字与别名合并后的统一查找表（token -> 位掩码）。 */
  readonly tokenMasks: ReadonlyMap<string, number>
  /** 取值名 -> 0-based 下标。 */
  readonly valueToIndex: ReadonlyMap<string, number>
}

/**
 * 预编译后的高性能领域上下文。
 * 全部查询表在 `compileDomain` 阶段一次性构造完毕，运行期只读。
 */
export interface CompiledDomain<TConcrete extends string = string> {
  readonly spec: TypeDomainSpec<TConcrete>
  readonly axisCount: number
  readonly axes: readonly CompiledAxis[]
  /** 构造器名 -> 声明规格。 */
  readonly ctorsByName: ReadonlyMap<string, ConstructorSpec>
  /** 构造器名 -> 联合类型单态化优先级。 */
  readonly ctorPriority: ReadonlyMap<string, number>
  /** 标识符 -> 归属轴索引及位掩码（供 `extends` 与裸轴表达式解析快速查表）。 */
  readonly axisTokenLookup: ReadonlyMap<string, { readonly axis: number; readonly mask: number }>
  /** 参数默认名 -> 归属轴索引。 */
  readonly defaultParamAxis: ReadonlyMap<string, number>
  /** 具体类型总数 $K$。 */
  readonly typeCount: number
  /** `TypeId -> TConcrete`。 */
  readonly idToType: readonly TConcrete[]
  /** `TConcrete -> TypeId`。 */
  readonly typeToId: ReadonlyMap<TConcrete, TypeId>
  /** 预编码的 `(family, axisValues)` -> `TypeId` 快速查找表（键为紧凑整型打包值）。 */
  readonly packedToId: ReadonlyMap<number, TypeId>
  /** `TypeId -> family`。 */
  readonly typeFamily: Int8Array
  /** `TypeId * axisCount + axis -> axisValueIndex`。 */
  readonly typeAxisValues: Int8Array

  /**
   * 隐式转换状态表（$K \times K$）：
   * `0` = 不允许转换，`1` = 隐式转换合法，`2` = 精确匹配。
   */
  readonly convStatus: Uint8Array
  /** 隐式转换失败原因整型码表（$K \times K$，配合 `FAILURE_KINDS` 还原）。 */
  readonly convFailure: Uint8Array
  /** 隐式转换总罚分表（$K \times K$，不允许转换时为 `+Infinity`）。 */
  readonly convPenalty: Float64Array
  /** 偏好结构距离表（$K \times K$）。 */
  readonly distanceLut: Uint8Array
  /** 静态平局打破权重表（长度 $K$）。 */
  readonly tieBreakLut: Float32Array
  /** 预缓存的各具体类型前向隐式可达 `TypeExpr`（长度 $K$）。 */
  readonly implicitExprById: readonly TypeExpr[]
  /** 预缓存的各具体类型精确常量 `TypeExpr`（长度 $K$）。 */
  readonly exactExprById: readonly TypeExpr[]

  readonly scoring: {
    readonly exactPreferredBonus: number
    readonly distanceMultiplier: number
    readonly preferredFirstBonus: number
    readonly clauseIndexWeight: number
  }
  readonly failureRank: Readonly<Record<FailureKind, number>>
  readonly defaultArgKeys: readonly string[]
}

/** 将 `(family, axisValues)` 打包为紧凑整数键（支持最多 5 条轴、每轴最多 31 个取值）。 */
export function packTypeKey(family: number, axisValues: readonly number[]): number {
  let key = family
  for (let i = 0; i < axisValues.length; i++) {
    key = (key << 5) | (axisValues[i]! & 31)
  }
  return key
}

/** 在两个失败原因中保留诊断价值更高的一项。 */
export function sharperFailure(
  domain: CompiledDomain<string>,
  a: FailureKind | null,
  b: FailureKind,
): FailureKind {
  if (!a) return b
  return domain.failureRank[b] > domain.failureRank[a] ? b : a
}

/** 将 `TypeDomainSpec` 一次性预编译为只读 `CompiledDomain`。 */
export function compileDomain<TConcrete extends string>(spec: TypeDomainSpec<TConcrete>): CompiledDomain<TConcrete> {
  const axisCount = spec.axes.length
  if (axisCount === 0 || axisCount > 5) {
    throw new Error(`领域 '${spec.id}' 的离散轴数量须在 1..5 之间，实际 ${axisCount}`)
  }

  const axes: CompiledAxis[] = []
  const axisTokenLookup = new Map<string, { axis: number; mask: number }>()
  const defaultParamAxis = new Map<string, number>()

  for (let i = 0; i < axisCount; i++) {
    const a = spec.axes[i]!
    if (a.values.length === 0 || a.values.length > 31) {
      throw new Error(`离散轴 '${a.name}' 的取值数量须在 1..31 之间`)
    }
    const fullMask = fullAxisMask(a.values.length)
    const defaultMask = a.defaultMask ?? fullMask
    const tokenMasks = new Map<string, number>()
    const valueToIndex = new Map<string, number>()

    for (let v = 0; v < a.values.length; v++) {
      const val = a.values[v]!
      valueToIndex.set(val, v)
      const bit = indexToBit(v)
      tokenMasks.set(val, bit)
    }
    if (a.keywords) {
      for (const [k, m] of Object.entries(a.keywords)) {
        tokenMasks.set(k, m)
        axisTokenLookup.set(k, { axis: i, mask: m })
      }
    }
    if (a.aliases) {
      for (const [k, m] of Object.entries(a.aliases)) {
        tokenMasks.set(k, m)
        axisTokenLookup.set(k, { axis: i, mask: m })
      }
    }
    if (a.defaultParamNames) {
      for (const name of a.defaultParamNames) defaultParamAxis.set(name, i)
    }

    axes.push({ index: i, spec: a, fullMask, defaultMask, tokenMasks, valueToIndex })
  }

  const ctorsByName = new Map<string, ConstructorSpec>()
  const ctorPriority = new Map<string, number>()
  for (const ctor of spec.constructors) {
    ctorsByName.set(ctor.name, ctor)
    ctorPriority.set(ctor.name, ctor.unionPriority)
  }

  const typeCount = spec.concreteTypes.length
  const idToType = spec.concreteTypes.slice()
  const typeToId = new Map<TConcrete, TypeId>()
  const packedToId = new Map<number, TypeId>()
  const typeFamily = new Int8Array(typeCount)
  const typeAxisValues = new Int8Array(typeCount * axisCount)

  for (let id = 0; id < typeCount; id++) {
    const t = idToType[id]!
    typeToId.set(t, id)
    const encoded = spec.encodeConcrete(t)
    typeFamily[id] = encoded.family
    for (let a = 0; a < axisCount; a++) {
      typeAxisValues[id * axisCount + a] = encoded.axisValues[a]!
    }
    packedToId.set(packTypeKey(encoded.family, encoded.axisValues), id)
  }

  // 一次性预编译 K×K 隐式转换矩阵与偏好距离矩阵
  const cellCount = typeCount * typeCount
  const convStatus = new Uint8Array(cellCount)
  const convFailure = new Uint8Array(cellCount)
  const convPenalty = new Float64Array(cellCount)
  const distanceLut = new Uint8Array(cellCount)
  const tieBreakLut = new Float32Array(typeCount)
  const implicitExprById: TypeExpr[] = new Array(typeCount)
  const exactExprById: TypeExpr[] = new Array(typeCount)

  for (let fromId = 0; fromId < typeCount; fromId++) {
    const fromType = idToType[fromId]!
    tieBreakLut[fromId] = spec.tieBreakWeight ? spec.tieBreakWeight(fromType) : fromId * 0.01
    implicitExprById[fromId] = spec.buildImplicitExpr(fromType)
    exactExprById[fromId] = spec.buildExactExpr(fromType)

    const rowOffset = fromId * typeCount
    for (let toId = 0; toId < typeCount; toId++) {
      const toType = idToType[toId]!
      const idx = rowOffset + toId
      const ev = spec.evaluateConversion(fromType, toType)
      if (ev.ok) {
        convStatus[idx] = ev.exact ? 2 : 1
        convPenalty[idx] = ev.penalty
      } else {
        convStatus[idx] = 0
        convFailure[idx] = FAILURE_TO_CODE[ev.failure ?? 'SHAPE_MISMATCH']
        convPenalty[idx] = Number.POSITIVE_INFINITY
      }
      distanceLut[idx] = spec.preferenceDistance
        ? Math.max(0, Math.min(255, Math.round(spec.preferenceDistance(fromType, toType))))
        : fromId === toId
          ? 0
          : 1
    }
  }

  return {
    spec,
    axisCount,
    axes,
    ctorsByName,
    ctorPriority,
    axisTokenLookup,
    defaultParamAxis,
    typeCount,
    idToType,
    typeToId,
    packedToId,
    typeFamily,
    typeAxisValues,
    convStatus,
    convFailure,
    convPenalty,
    distanceLut,
    tieBreakLut,
    implicitExprById,
    exactExprById,
    scoring: spec.scoring ?? DEFAULT_SCORING,
    failureRank: spec.failureRank ?? DEFAULT_FAILURE_RANK,
    defaultArgKeys: spec.defaultArgKeys ?? ['a', 'b', 'c', 'd'],
  }
}

/** 按预编译查找表 $O(1)$ 查询源类型到目标类型的隐式转换是否允许。 */
export function canImplicitlyConvert<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  from: TConcrete,
  to: TConcrete,
): boolean {
  const fromId = domain.typeToId.get(from)
  const toId = domain.typeToId.get(to)
  if (fromId === undefined || toId === undefined) return false
  return domain.convStatus[fromId * domain.typeCount + toId]! !== 0
}
