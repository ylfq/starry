/**
 * 通用按需单态化与双索引（`bindingCacheKey` + `signatureId`）缓存器。
 * 彻底消除节点注册启动期的笛卡尔重载表预展开，同时保证高频签名查找与历史存档按 ID 还原的极速命中。
 */

import { bindingCacheKey, type ConcreteBindings, type GenericClause, type TypeScheme } from '../ast/TypeAst'
import type { CompiledDomain } from '../domain/CompiledDomain'
import type { ConcretePortPair } from '../domain/TypeDomainSpec'
import {
  bindingPivot,
  canonicalSignatureId,
  computeDefaultBindings,
  enumerateSchemeBindings,
  instantiateClausePorts,
} from '../engine/ClauseInstantiator'

/** 传给宿主单态化工厂函数的完整上下文。 */
export interface MonomorphBuildContext<TConcrete extends string> {
  readonly clause: GenericClause
  readonly bindings: ConcreteBindings
  readonly inputs: readonly (ConcretePortPair<TConcrete> & { readonly key: string })[]
  readonly outputs: readonly ConcretePortPair<TConcrete>[]
  readonly id: string
  readonly pivot: TConcrete | undefined
}

/** 按需单态化签名缓存句柄。 */
export interface PolymorphicCache<TSig extends { readonly id: string }> {
  readonly isPolymorphic: boolean
  readonly defaultBindings: ConcreteBindings
  readonly defaultSignature: TSig
  /** 按具体绑定按需实例化并双索引缓存。 */
  instantiate(bindings: ConcreteBindings): TSig
  /** 按持久化 `signatureId` 查找或按需实例化（未命中返回 `null`）。 */
  resolveById(signatureId?: string): TSig | null
  /** 按需枚举并缓存全部不重复候选签名（默认签名置首）。 */
  selectable(): readonly TSig[]
}

/** 为单个 `TypeScheme` 创建懒单态化双索引缓存管理器。 */
export function createPolymorphicCache<TConcrete extends string, TSig extends { readonly id: string }>(
  domain: CompiledDomain<TConcrete>,
  scheme: TypeScheme<TConcrete>,
  buildSignature: (ctx: MonomorphBuildContext<TConcrete>) => TSig,
  idStyle?: string,
): PolymorphicCache<TSig> {
  const isPolymorphic = scheme.clauses.length > 1 || scheme.clauses.some(c => c.typeParams.length > 0)
  const byBindingKey = new Map<string, TSig>()
  const bySignatureId = new Map<string, TSig>()
  let selectableCache: readonly TSig[] | null = null

  function instantiate(bindings: ConcreteBindings): TSig {
    const bKey = bindingCacheKey(bindings)
    const cached = byBindingKey.get(bKey)
    if (cached) return cached

    const clause = scheme.clauses[bindings.clauseIndex] ?? scheme.clauses[0]!
    const ports = instantiateClausePorts(domain, clause, bindings)
    const pivot = bindingPivot(domain, clause, bindings, ports.inputs, ports.outputs)
    const id = canonicalSignatureId(domain, clause, scheme.clauses.length, ports.inputs, ports.outputs, pivot, idStyle)
    const built = buildSignature({
      clause,
      bindings,
      inputs: ports.inputs,
      outputs: ports.outputs,
      id,
      pivot,
    })
    byBindingKey.set(bKey, built)
    if (!bySignatureId.has(id)) bySignatureId.set(id, built)
    return built
  }

  const defaultBindings = computeDefaultBindings(domain, scheme)
  const defaultSignature = instantiate(defaultBindings)

  function resolveById(signatureId?: string): TSig | null {
    if (!signatureId || signatureId === defaultSignature.id) return defaultSignature
    const cached = bySignatureId.get(signatureId)
    if (cached) return cached
    if (!isPolymorphic) return null

    for (const b of enumerateSchemeBindings(domain, scheme)) {
      const clause = scheme.clauses[b.clauseIndex]!
      const ports = instantiateClausePorts(domain, clause, b)
      const pivot = bindingPivot(domain, clause, b, ports.inputs, ports.outputs)
      const id = canonicalSignatureId(
        domain,
        clause,
        scheme.clauses.length,
        ports.inputs,
        ports.outputs,
        pivot,
        idStyle,
      )
      if (id === signatureId) return instantiate(b)
    }
    return null
  }

  function selectable(): readonly TSig[] {
    if (selectableCache) return selectableCache
    if (!isPolymorphic) {
      selectableCache = [defaultSignature]
      return selectableCache
    }
    const seen = new Set<string>([defaultSignature.id])
    const list: TSig[] = [defaultSignature]
    for (const b of enumerateSchemeBindings(domain, scheme)) {
      const sig = instantiate(b)
      if (!seen.has(sig.id)) {
        seen.add(sig.id)
        list.push(sig)
      }
    }
    selectableCache = list
    return selectableCache
  }

  return {
    isPolymorphic,
    defaultBindings,
    defaultSignature,
    instantiate,
    resolveById,
    selectable,
  }
}
