/**
 * 通用类型求解器的输入输出数据契约与结构化诊断构建器。
 */

import {
  EMPTY_ENV,
  type ConcreteBindings,
  type FailureKind,
  type GenericClause,
  type TypeScheme,
  type VarEnv,
} from '../ast/TypeAst'
import { formatTypeExpr } from '../ast/TypeFormat'
import type { CompiledDomain } from '../domain/CompiledDomain'
import type { ConcretePortPair } from '../domain/TypeDomainSpec'
import { resolveClausePort } from './BitmaskUnifier'

/** 求解器输入的单条有向连线描述。 */
export interface SolverEdge {
  readonly from: string
  readonly to: string
  readonly input: string
  readonly output?: string | undefined
}

/** 求解器输入的单个节点类型约束描述。 */
export interface SolverNode<TConcrete extends string = string> {
  readonly id: string
  readonly label?: string | undefined
  readonly scheme: TypeScheme<TConcrete>
  readonly overloadable: boolean
  /** 节点的当前/偏好具体绑定（当输入未完全决定全部参数时尽量保留）。 */
  readonly preferred?: ConcreteBindings | undefined
  /** 是否锁定为唯一绑定（用于检测某特定签名是否与当前图兼容）。 */
  readonly locked?: ConcreteBindings | undefined
}

/** 求解过程中某节点尚存活的单条泛型子句及其收窄后的紧凑变量域。 */
export interface AliveClause {
  readonly clauseIndex: number
  readonly env: VarEnv
}

/** 求解完成后单个节点锁定下来的唯一具体签名及展开端口。 */
export interface SolvedNode<TConcrete extends string = string> {
  readonly id: string
  readonly clauseIndex: number
  readonly clause: GenericClause
  readonly bindings: ConcreteBindings
  readonly inputs: readonly (ConcretePortPair<TConcrete> & { readonly key: string })[]
  readonly outputs: readonly ConcretePortPair<TConcrete>[]
  readonly pivot: TConcrete | undefined
}

/** 类型校验失败的机器可读错误码。 */
export type DiagnosticCode = 'CYCLE' | 'DUPLICATE_INPUT' | FailureKind

/** 面向编辑器提示条的结构化类型诊断对象。 */
export interface TypeDiagnostic {
  readonly code: DiagnosticCode
  readonly edge?: SolverEdge | undefined
  readonly expected?: string | undefined
  readonly actual?: string | undefined
  readonly message: string
}

/** 整图类型求解结果。 */
export type SolveResult<TConcrete extends string = string> =
  | {
      readonly ok: true
      readonly resolved: Map<string, SolvedNode<TConcrete>>
      readonly narrowed: Map<string, readonly AliveClause[]>
    }
  | {
      readonly ok: false
      readonly diagnostic: TypeDiagnostic
    }

/** 汇总目标节点在当前存活子句集合下指定输入端口仍可接受的类型文本。 */
function summarizeAliveInputPort<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  node: SolverNode<TConcrete>,
  alive: readonly AliveClause[],
  portKey: string,
): string {
  const parts = new Set<string>()
  for (let i = 0; i < alive.length; i++) {
    const item = alive[i]!
    const clause = node.scheme.clauses[item.clauseIndex]
    if (!clause) continue
    const resolved = resolveClausePort(domain, clause, 'in', portKey, item.env)
    if (resolved) parts.add(formatTypeExpr(domain, resolved.expr, resolved.env, clause))
  }
  if (parts.size === 0) {
    const fallbackClause = node.scheme.clauses[alive[0]?.clauseIndex ?? 0]
    const fallbackPort =
      fallbackClause?.inputs.find(p => !p.variadic && p.key === portKey) ?? fallbackClause?.inputs[0]
    if (fallbackPort) return formatTypeExpr(domain, fallbackPort.type, alive[0]?.env ?? EMPTY_ENV, fallbackClause)
    return '未知类型'
  }
  return [...parts].join(' | ')
}

/** 构造前向单步合一失败时的精准结构化诊断信息（文本模板可由领域覆写）。 */
export function buildForwardFailureDiagnostic<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  edge: SolverEdge,
  reason: FailureKind,
  emittedType: TConcrete,
  toNode: SolverNode<TConcrete>,
  toAlive: readonly AliveClause[],
): TypeDiagnostic {
  const actual = domain.spec.formatConcrete(emittedType)
  const expected = summarizeAliveInputPort(domain, toNode, toAlive, edge.input)

  const message = domain.spec.formatForwardDiagnostic
    ? domain.spec.formatForwardDiagnostic({
        code: reason,
        ...(toNode.label !== undefined ? { targetLabel: toNode.label } : {}),
        portKey: edge.input,
        emittedType,
        actualText: actual,
        expectedText: expected,
      })
    : defaultForwardDiagnosticMessage(reason, toNode.label, edge.input, actual, expected)

  return {
    code: reason,
    edge,
    actual,
    expected,
    message,
  }
}

function defaultForwardDiagnosticMessage(
  reason: FailureKind,
  label: string | undefined,
  portKey: string,
  actual: string,
  expected: string,
): string {
  const targetName = label ? `「${label}」` : '目标节点'
  switch (reason) {
    case 'DIM_MISMATCH':
      return `维度不兼容：上游输出 ${actual} 与${targetName}的维度约束 ${expected} 冲突`
    case 'SCALAR_MISMATCH':
      return `元素类型不兼容：上游输出 ${actual} 与${targetName}要求的类型 ${expected} 冲突`
    case 'PORT_MISSING':
      return `端口不兼容：${targetName}当前签名不支持端口 ${portKey}`
    default:
      return `类型不兼容：无法将 ${actual} 连接到${targetName}（期望 ${expected}）`
  }
}
