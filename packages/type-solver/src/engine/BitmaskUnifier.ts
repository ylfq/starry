/**
 * 通用多轴位掩码双向合一器与变长 `Tuple` 端口解析器。
 * 将任意领域的产品类型合一统一坍缩为 `family` 比对 + 按离散轴位与循环，
 * 并在联合类型分支成功时对变量域按位求并，无损保留完整可行解空间。
 */

import {
  EMPTY_ENV,
  cloneEnv,
  type AxisExpr,
  type FailureKind,
  type GenericClause,
  type TypeExpr,
  type VarEnv,
} from '../ast/TypeAst'
import { sharperFailure, type CompiledDomain } from '../domain/CompiledDomain'

/** 双向合一结果：成功时返回收窄后的双侧紧凑变量域与命中的入参联合分支下标。 */
export type UnifyResult =
  | {
      readonly ok: true
      readonly outEnv: VarEnv
      readonly inEnv: VarEnv
      readonly matchedBranches: readonly number[]
    }
  | {
      readonly ok: false
      readonly reason: FailureKind
    }

/** 在给定变量环境下读取单个轴表达式的当前位掩码。 */
export function evalAxisMask(expr: AxisExpr, env: VarEnv): number {
  switch (expr.kind) {
    case 'axisConst':
      return expr.bit
    case 'axisVar':
      return env[expr.slot] ?? 0
    case 'axisMask':
      return expr.mask
  }
}

/** 若轴表达式为参数变量槽位，将收窄后的位掩码写回紧凑环境。 */
function writeAxisMask(expr: AxisExpr, env: VarEnv, mask: number): void {
  if (expr.kind === 'axisVar') env[expr.slot] = mask
}

/** 原子产品类型合一（不含顶层 `union`）：`family` 校验 + 全轴位与求交。 */
function unifyAtomic<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  outExpr: TypeExpr,
  baseOutEnv: VarEnv,
  inExpr: TypeExpr,
  baseInEnv: VarEnv,
): UnifyResult {
  if (outExpr.kind !== 'product' || inExpr.kind !== 'product') {
    return { ok: false, reason: 'SHAPE_MISMATCH' }
  }
  if (outExpr.family !== inExpr.family) {
    return { ok: false, reason: 'SHAPE_MISMATCH' }
  }

  const outEnv = cloneEnv(baseOutEnv)
  const inEnv = cloneEnv(baseInEnv)
  const axisCount = domain.axisCount

  for (let i = 0; i < axisCount; i++) {
    const aExpr = outExpr.axes[i]!
    const bExpr = inExpr.axes[i]!
    const maskA = evalAxisMask(aExpr, outEnv) & outExpr.guards[i]!
    const maskB = evalAxisMask(bExpr, inEnv) & inExpr.guards[i]!
    const intersection = maskA & maskB
    if (intersection === 0) {
      const axis = domain.axes[i]!
      const reason: FailureKind = axis.spec.classifyMismatch
        ? axis.spec.classifyMismatch(maskA, maskB)
        : i === 0
          ? 'DIM_MISMATCH'
          : 'SCALAR_MISMATCH'
      return { ok: false, reason }
    }
    writeAxisMask(aExpr, outEnv, intersection)
    writeAxisMask(bExpr, inEnv, intersection)
  }

  return { ok: true, outEnv, inEnv, matchedBranches: [0] }
}

/** 对多个可行分支的紧凑变量域逐槽位按位求并，无损保留完整解空间。 */
function joinEnvs(envs: readonly VarEnv[]): VarEnv {
  const first = envs[0]!
  const len = first.length
  if (len === 0) return EMPTY_ENV
  if (envs.length === 1) return first
  const joined = first.slice()
  for (let e = 1; e < envs.length; e++) {
    const cur = envs[e]!
    for (let i = 0; i < len; i++) {
      joined[i] = joined[i]! | cur[i]!
    }
  }
  return joined
}

/**
 * 双向合一两个通用 `TypeExpr`（支持单侧或双侧联合类型）。
 * 存在多个可行联合分支时对可行环境按位求并；全部失败时按 `failureRank` 返回最具体原因。
 */
export function unifyTypeExprs<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  outExpr: TypeExpr,
  outEnv: VarEnv,
  inExpr: TypeExpr,
  inEnv: VarEnv,
): UnifyResult {
  // 常见单原子快路径：跳过数组与 Set 分配
  if (outExpr.kind !== 'union' && inExpr.kind !== 'union') {
    return unifyAtomic(domain, outExpr, outEnv, inExpr, inEnv)
  }

  const outBranches = outExpr.kind === 'union' ? outExpr.branches : [outExpr]
  const inBranches = inExpr.kind === 'union' ? inExpr.branches : [inExpr]

  const okOutEnvs: VarEnv[] = []
  const okInEnvs: VarEnv[] = []
  const matchedBranches: number[] = []
  let seenBranchMask = 0
  let bestErr: FailureKind | null = null
  const baseDomain = domain as unknown as CompiledDomain<string>

  for (let i = 0; i < outBranches.length; i++) {
    const ob = outBranches[i]!
    for (let j = 0; j < inBranches.length; j++) {
      const res = unifyAtomic(domain, ob, outEnv, inBranches[j]!, inEnv)
      if (res.ok) {
        okOutEnvs.push(res.outEnv)
        okInEnvs.push(res.inEnv)
        if ((seenBranchMask & (1 << j)) === 0) {
          seenBranchMask |= 1 << j
          matchedBranches.push(j)
        }
      } else {
        bestErr = sharperFailure(baseDomain, bestErr, res.reason)
      }
    }
  }

  if (okOutEnvs.length === 0) {
    return { ok: false, reason: bestErr ?? 'SHAPE_MISMATCH' }
  }

  return {
    ok: true,
    outEnv: joinEnvs(okOutEnvs),
    inEnv: joinEnvs(okInEnvs),
    matchedBranches,
  }
}

/**
 * 解析子句中指定端口的 `TypeExpr`（支持普通命名端口与变长 `Tuple<dim, elem>` 端口）。
 * 访问变长端口的第 `k` 个分量时，同时按领域策略将长度轴收窄为 `count >= k + 1`。
 */
export function resolveClausePort<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  clause: GenericClause,
  direction: 'in' | 'out',
  portKey: string | undefined,
  baseEnv: VarEnv,
): { readonly expr: TypeExpr; readonly env: VarEnv } | null {
  const ports = direction === 'in' ? clause.inputs : clause.outputs
  for (let i = 0; i < ports.length; i++) {
    const p = ports[i]!
    if (!p.variadic && p.key === portKey) {
      return { expr: p.type, env: cloneEnv(baseEnv) }
    }
  }

  const variadicPolicy = domain.spec.variadic
  if (!variadicPolicy || portKey === undefined) return null

  let variadicPort: (typeof ports)[number] | undefined
  for (let i = 0; i < ports.length; i++) {
    const p = ports[i]!
    if (p.variadic && p.type.kind === 'tuple') {
      variadicPort = p
      break
    }
  }
  if (!variadicPort || variadicPort.type.kind !== 'tuple') return null

  const laneIdx = variadicPolicy.keyToIndex(portKey, direction, variadicPort.type.elem)
  if (laneIdx < 0) return null

  const env = cloneEnv(baseEnv)
  const reqMask = variadicPolicy.minCountMask(laneIdx + 1) & variadicPolicy.validDimMask
  const nextDim = evalAxisMask(variadicPort.type.dim, env) & reqMask
  if (nextDim === 0) return null
  writeAxisMask(variadicPort.type.dim, env, nextDim)
  return { expr: variadicPort.type.elem, env }
}
