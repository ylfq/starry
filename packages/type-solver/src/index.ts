/**
 * `@starry/type-solver` 通用有限域位掩码类型求解包统一入口。
 * 通过 `createTypeSolver(domainSpec)` 载入任意领域规则并预编译高性能查找表。
 */

import type { ConcreteBindings, GenericClause, TypeExpr, TypeScheme, VarEnv } from './ast/TypeAst'
import { describeTypeExpr, formatClause, formatScheme, formatTypeExpr } from './ast/TypeFormat'
import { canImplicitlyConvert, compileDomain, type CompiledDomain } from './domain/CompiledDomain'
import type { TypeDomainSpec } from './domain/TypeDomainSpec'
import { isSingleClauseConcrete, parseClause, parseScheme } from './dsl/SignatureParser'
import { evalAxisMask, resolveClausePort, unifyTypeExprs } from './engine/BitmaskUnifier'
import {
  bindingPivot,
  canonicalSignatureId,
  computeDefaultBindings,
  concreteMatchesPortExpr,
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

export {
  EMPTY_ENV,
  bindingCacheKey,
  cloneEnv,
  firstBitIndex,
  fullAxisMask,
  indexToBit,
  initClauseEnv,
  isSingleBit,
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
  SignatureIdContext,
  TypeDomainSpec,
  VariadicPortPolicy,
} from './domain/TypeDomainSpec'

export {
  FAILURE_KINDS,
  canImplicitlyConvert,
  compileDomain,
  packTypeKey,
  sharperFailure,
  type CompiledAxis,
  type CompiledDomain,
} from './domain/CompiledDomain'

export { tokenizeSignature, type Token, type TokenKind } from './dsl/SignatureLexer'
export { isSingleClauseConcrete, parseClause, parseScheme } from './dsl/SignatureParser'
export { evalAxisMask, resolveClausePort, unifyTypeExprs, type UnifyResult } from './engine/BitmaskUnifier'
export {
  bindingPivot,
  buildBindings,
  canonicalSignatureId,
  computeDefaultBindings,
  concreteMatchesPortExpr,
  enumerateClauseBindings,
  enumerateSchemeBindings,
  evaluateTypeExpr,
  evaluateTypeExprId,
  instantiateClausePorts,
} from './engine/ClauseInstantiator'
export { resolvePreferredPivotId, scoreLocalCandidate } from './engine/CandidateScorer'
export {
  buildForwardFailureDiagnostic,
  type AliveClause,
  type DiagnosticCode,
  type SolvedNode,
  type SolveResult,
  type SolverEdge,
  type SolverNode,
  type TypeDiagnostic,
} from './engine/Diagnostics'
export { solveGraphTypes, solveSingleNode, type SingleNodeSolveResult } from './engine/GraphTypeSolver'
export { findCompatiblePorts } from './engine/IncrementalCompat'
export {
  createPolymorphicCache,
  type MonomorphBuildContext,
  type PolymorphicCache,
} from './registry/PolymorphicRegistry'

/** 绑定到特定 `CompiledDomain` 的便捷门面实例。 */
export interface TypeSolverInstance<TConcrete extends string> {
  readonly domain: CompiledDomain<TConcrete>
  parseClause(source: string, index?: number): GenericClause
  parseScheme(sources: readonly string[], preferredFirst?: TConcrete): TypeScheme<TConcrete>
  isSingleClauseConcrete(scheme: TypeScheme<TConcrete>): boolean
  canImplicitlyConvert(from: TConcrete, to: TConcrete): boolean
  unify(outExpr: TypeExpr, outEnv: VarEnv, inExpr: TypeExpr, inEnv: VarEnv): ReturnType<typeof unifyTypeExprs>
  resolveClausePort(
    clause: GenericClause,
    direction: 'in' | 'out',
    portKey: string | undefined,
    env: VarEnv,
  ): { readonly expr: TypeExpr; readonly env: VarEnv } | null
  evaluateTypeExpr(expr: TypeExpr, bindings: ConcreteBindings): TConcrete
  instantiateClausePorts(clause: GenericClause, bindings: ConcreteBindings): ReturnType<typeof instantiateClausePorts<TConcrete>>
  enumerateClauseBindings(clause: GenericClause, env?: VarEnv): ConcreteBindings[]
  enumerateSchemeBindings(scheme: TypeScheme<TConcrete>): ConcreteBindings[]
  computeDefaultBindings(scheme: TypeScheme<TConcrete>): ConcreteBindings
  concreteMatchesPortExpr(emitted: TConcrete, portExpr: TypeExpr, bindings: ConcreteBindings): boolean
  bindingPivot: typeof bindingPivot<TConcrete>
  canonicalSignatureId: typeof canonicalSignatureId<TConcrete>
  solve(nodes: readonly SolverNode<TConcrete>[], edges: readonly SolverEdge[]): SolveResult<TConcrete>
  findCompatiblePorts(
    nodes: readonly SolverNode<TConcrete>[],
    edges: readonly SolverEdge[],
    pending: { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined },
    candidatePorts: readonly { readonly id: string; readonly input?: string | undefined; readonly output?: string | undefined }[],
  ): Set<string>
  createPolymorphicCache<TSig extends { readonly id: string }>(
    scheme: TypeScheme<TConcrete>,
    buildSignature: (ctx: MonomorphBuildContext<TConcrete>) => TSig,
    idStyle?: string,
  ): PolymorphicCache<TSig>
  formatTypeExpr(expr: TypeExpr, env?: VarEnv | null, clause?: GenericClause): string
  formatClause(clause: GenericClause, includeParamNames?: boolean): string
  formatScheme(scheme: TypeScheme<TConcrete>, separator?: string): string
  describeTypeExpr(expr: TypeExpr, clause: GenericClause): string | null
  evalAxisMask: typeof evalAxisMask
  evaluateTypeExprId: typeof evaluateTypeExprId<TConcrete>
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
    instantiateClausePorts: (clause, bindings) => instantiateClausePorts(domain, clause, bindings),
    enumerateClauseBindings: (clause, env) => enumerateClauseBindings(domain, clause, env),
    enumerateSchemeBindings: scheme => enumerateSchemeBindings(domain, scheme),
    computeDefaultBindings: scheme => computeDefaultBindings(domain, scheme),
    concreteMatchesPortExpr: (emitted, portExpr, bindings) => concreteMatchesPortExpr(domain, emitted, portExpr, bindings),
    bindingPivot,
    canonicalSignatureId,
    solve: (nodes, edges) => solveGraphTypes(domain, nodes, edges),
    findCompatiblePorts: (nodes, edges, pending, candidatePorts) =>
      findCompatiblePorts(domain, nodes, edges, pending, candidatePorts),
    createPolymorphicCache: (scheme, buildSignature, idStyle) =>
      createPolymorphicCache(domain, scheme, buildSignature, idStyle),
    formatTypeExpr: (expr, env = null, clause) => formatTypeExpr(domain, expr, env, clause),
    formatClause: (clause, includeParamNames = false) => formatClause(domain, clause, includeParamNames),
    formatScheme: (scheme, separator = '\n') => formatScheme(domain, scheme, separator),
    describeTypeExpr: (expr, clause) => describeTypeExpr(domain, expr, clause),
    evalAxisMask,
    evaluateTypeExprId,
  }
}
