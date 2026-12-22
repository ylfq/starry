/**
 * `@starry/type-solver` 通用有限域位掩码类型求解包统一入口。
 * 通过 `createTypeSolver(domainSpec)` 载入任意领域规则并预编译高性能查找表。
 */

import type { ConcreteBindings, GenericClause, TypeExpr, TypeId, TypeScheme, VarEnv } from './ast/TypeAst'
import { describeTypeExpr, formatClause, formatScheme, formatTypeExpr } from './ast/TypeFormat'
import { canImplicitlyConvert, compileDomain, type CompiledDomain } from './domain/CompiledDomain'
import type { ConcretePortPair, TypeDomainSpec } from './domain/TypeDomainSpec'
import { isSingleClauseConcrete, parseClause, parseScheme } from './dsl/SignatureParser'
import { resolveClausePort, unifyTypeExprs } from './engine/BitmaskUnifier'
import {
  bindingPivot,
  canonicalSignatureId,
  computeDefaultBindings,
  enumerateClauseBindings,
  enumerateSchemeBindings,
  evaluateTypeExpr,
  evaluateTypeExprId,
  instantiateClausePorts,
} from './engine/ClauseInstantiator'
import type { SolveResult, SolverEdge, SolverNode } from './engine/Diagnostics'
import { solveGraphTypes } from './engine/GraphTypeSolver'
import { findCompatiblePorts } from './engine/IncrementalCompat'
import {
  createPolymorphicCache,
  type MonomorphBuildContext,
  type PolymorphicCache,
} from './registry/PolymorphicRegistry'

// ==================== 子模块公共类型与基础函数重导出 ====================

export {
  cloneEnv,
  indexToBit,
  initClauseEnv,
  maskToIndices,
  singleBitIndex,
  type AxisExpr,
  type ClausePort,
  type ConcreteBindings,
  type FailureKind,
  type GenericClause,
  type TypeExpr,
  type TypeId,
  type TypeParamDecl,
  type TypeScheme,
  type VarEnv,
} from './ast/TypeAst'

export {
  describeTypeExpr,
  formatAxisExpr,
  formatAxisMask,
  formatAxisValue,
  formatClause,
  formatScheme,
  formatTypeExpr,
} from './ast/TypeFormat'

export type {
  AxisSpec,
  ConcretePortPair,
  ConstructorSpec,
  ConversionEval,
  DiagnosticFormatContext,
  PostUnifyClauseContext,
  PostUnifyClauseResult,
  ProductFormatHelpers,
  SignatureIdContext,
  TypeDomainSpec,
  VariadicPortPolicy,
} from './domain/TypeDomainSpec'

export {
  canImplicitlyConvert,
  compileDomain,
  type CompiledAxis,
  type CompiledDomain,
} from './domain/CompiledDomain'

export { parseClause, parseScheme } from './dsl/SignatureParser'
export { evalAxisMask, type UnifyResult } from './engine/BitmaskUnifier'
export type {
  AliveClause,
  DiagnosticCode,
  SolvedNode,
  SolveResult,
  SolverEdge,
  SolverNode,
  TypeDiagnostic,
} from './engine/Diagnostics'
export { solveGraphTypes } from './engine/GraphTypeSolver'
export { findCompatiblePorts } from './engine/IncrementalCompat'
export {
  createPolymorphicCache,
  type MonomorphBuildContext,
  type PolymorphicCache,
} from './registry/PolymorphicRegistry'

/** 绑定到特定 `CompiledDomain` 的便捷门面实例（封装解析、合一、枚举、整图求解、兼容探测与格式化全部能力）。 */
export interface TypeSolverInstance<TConcrete extends string> {
  /** 启动期预编译完成的只读领域查找表上下文。 */
  readonly domain: CompiledDomain<TConcrete>
  /** 解析单条类 TS 泛型签名子句。 */
  parseClause(source: string, index?: number): GenericClause
  /** 解析由一条或多条子句组成的节点类型方案（`TypeScheme`）。 */
  parseScheme(sources: readonly string[], preferredFirst?: TConcrete): TypeScheme<TConcrete>
  /** 判断类型方案是否仅含单条全具体子句（无需多态求解）。 */
  isSingleClauseConcrete(scheme: TypeScheme<TConcrete>): boolean
  /** $O(1)$ 查询具体类型 `from` 是否允许隐式转换为 `to`。 */
  canImplicitlyConvert(from: TConcrete, to: TConcrete): boolean
  /** 在各自变量环境下对输出类型与输入类型执行多轴位掩码双向合一。 */
  unify(outExpr: TypeExpr, outEnv: VarEnv, inExpr: TypeExpr, inEnv: VarEnv): ReturnType<typeof unifyTypeExprs>
  /** 解析子句中指定方向与端口键对应的类型表达式，并按需收窄变长元组维度约束。 */
  resolveClausePort(
    clause: GenericClause,
    direction: 'in' | 'out',
    portKey: string | undefined,
    env: VarEnv,
  ): { readonly expr: TypeExpr; readonly env: VarEnv } | null
  /** 根据具体绑定将类型表达式求值为具体类型名。 */
  evaluateTypeExpr(expr: TypeExpr, bindings: ConcreteBindings): TConcrete
  /** 根据具体绑定将类型表达式求值为紧凑整型 `TypeId`。 */
  evaluateTypeExprId(expr: TypeExpr, bindings: ConcreteBindings): TypeId
  /** 根据具体绑定展开子句的全部具体输入与输出端口列表。 */
  instantiateClausePorts(
    clause: GenericClause,
    bindings: ConcreteBindings,
  ): ReturnType<typeof instantiateClausePorts<TConcrete>>
  /** 按位掩码域深度优先枚举单条子句的全部合法具体绑定。 */
  enumerateClauseBindings(clause: GenericClause, env?: VarEnv): ConcreteBindings[]
  /** 枚举整个类型方案所有子句的全部合法具体绑定。 */
  enumerateSchemeBindings(scheme: TypeScheme<TConcrete>): ConcreteBindings[]
  /** 计算节点在无外部连线约束时的默认具体绑定。 */
  computeDefaultBindings(scheme: TypeScheme<TConcrete>): ConcreteBindings
  /** 计算当前具体绑定的代表主类型（`pivot`），供偏好距离评分与签名标识使用。 */
  bindingPivot(
    clause: GenericClause,
    bindings: ConcreteBindings,
    inputs: readonly ConcretePortPair<TConcrete>[],
    outputs: readonly ConcretePortPair<TConcrete>[],
  ): TConcrete | undefined
  /** 构造持久化兼容的规范 `signatureId`。 */
  canonicalSignatureId(
    clause: GenericClause,
    totalClauses: number,
    inputs: readonly ConcretePortPair<TConcrete>[],
    outputs: readonly ConcretePortPair<TConcrete>[],
    pivot: TConcrete | undefined,
    style?: string,
  ): string
  /** 按 Kahn 拓扑序执行全图纯前向多态类型求解并输出诊断信息。 */
  solve(nodes: readonly SolverNode<TConcrete>[], edges: readonly SolverEdge[]): SolveResult<TConcrete>
  /** 拖线期间结合环路预剪枝与下游局部增量求解，返回全部兼容的目标端口键集合。 */
  findCompatiblePorts(
    nodes: readonly SolverNode<TConcrete>[],
    edges: readonly SolverEdge[],
    pending: { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined },
    candidatePorts: readonly { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined }[],
  ): Set<string>
  /** 构建按需懒单态化与双索引缓存器，避免启动期展开庞大笛卡尔重载表。 */
  createPolymorphicCache<TSig extends { readonly id: string }>(
    scheme: TypeScheme<TConcrete>,
    buildSignature: (ctx: MonomorphBuildContext<TConcrete>) => TSig,
    idStyle?: string,
  ): PolymorphicCache<TSig>
  /** 格式化单个类型表达式为可读签名字符串。 */
  formatTypeExpr(expr: TypeExpr, env?: VarEnv | null, clause?: GenericClause): string
  /** 格式化单条泛型子句为完整签名字符串。 */
  formatClause(clause: GenericClause, includeParamNames?: boolean): string
  /** 将多条子句格式化为多行或分隔符拼接的完整方案文本。 */
  formatScheme(scheme: TypeScheme<TConcrete>, separator?: string): string
  /** 为端口悬浮提示生成泛型变量的中文范围约束说明。 */
  describeTypeExpr(expr: TypeExpr, clause: GenericClause): string | null
}

/** 载入领域规则规格并一次性预编译查找表，返回绑定该领域的类型求解门面实例。 */
export function createTypeSolver<TConcrete extends string>(
  spec: TypeDomainSpec<TConcrete>,
): TypeSolverInstance<TConcrete> {
  const domain = compileDomain(spec)
  return {
    domain,
    parseClause: (source, index = 0) => parseClause(domain, source, index),
    parseScheme: (sources, preferredFirst) => parseScheme(domain, sources, preferredFirst),
    isSingleClauseConcrete,
    canImplicitlyConvert: (from, to) => canImplicitlyConvert(domain, from, to),
    unify: (outExpr, outEnv, inExpr, inEnv) => unifyTypeExprs(domain, outExpr, outEnv, inExpr, inEnv),
    resolveClausePort: (clause, direction, portKey, env) => resolveClausePort(domain, clause, direction, portKey, env),
    evaluateTypeExpr: (expr, bindings) => evaluateTypeExpr(domain, expr, bindings),
    evaluateTypeExprId: (expr, bindings) => evaluateTypeExprId(domain, expr, bindings),
    instantiateClausePorts: (clause, bindings) => instantiateClausePorts(domain, clause, bindings),
    enumerateClauseBindings: (clause, env) => enumerateClauseBindings(clause, env),
    enumerateSchemeBindings: scheme => enumerateSchemeBindings(scheme),
    computeDefaultBindings: scheme => computeDefaultBindings(domain, scheme),
    bindingPivot: (clause, bindings, inputs, outputs) => bindingPivot(domain, clause, bindings, inputs, outputs),
    canonicalSignatureId: (clause, totalClauses, inputs, outputs, pivot, style) =>
      canonicalSignatureId(domain, clause, totalClauses, inputs, outputs, pivot, style),
    solve: (nodes, edges) => solveGraphTypes(domain, nodes, edges),
    findCompatiblePorts: (nodes, edges, pending, candidatePorts) =>
      findCompatiblePorts(domain, nodes, edges, pending, candidatePorts),
    createPolymorphicCache: (scheme, buildSignature, idStyle) =>
      createPolymorphicCache(domain, scheme, buildSignature, idStyle),
    formatTypeExpr: (expr, env = null, clause) => formatTypeExpr(domain, expr, env, clause),
    formatClause: (clause, includeParamNames = false) => formatClause(domain, clause, includeParamNames),
    formatScheme: (scheme, separator = '\n') => formatScheme(domain, scheme, separator),
    describeTypeExpr: (expr, clause) => describeTypeExpr(domain, expr, clause),
  }
}
