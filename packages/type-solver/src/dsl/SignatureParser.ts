/**
 * 领域驱动的通用类 TS 泛型签名递归下降解析器与子句缓存入口。
 * 根据 `CompiledDomain` 中注册的离散轴、关键字别名与构造器自动解析任意领域的泛型签名。
 */

import {
  indexToBit,
  singleBitIndex,
  type AxisExpr,
  type ClausePort,
  type GenericClause,
  type TypeExpr,
  type TypeParamDecl,
  type TypeScheme,
} from '../ast/TypeAst'
import type { CompiledDomain } from '../domain/CompiledDomain'
import type { ConstructorSpec } from '../domain/TypeDomainSpec'
import { tokenizeSignature, type Token } from './SignatureLexer'

/** 单条泛型签名子句的递归下降解析器。 */
class DomainSignatureParser<TConcrete extends string> {
  private readonly domain: CompiledDomain<TConcrete>
  private readonly source: string
  private readonly tokens: Token[]
  private pos = 0
  private readonly params = new Map<string, TypeParamDecl>()

  constructor(domain: CompiledDomain<TConcrete>, source: string) {
    this.domain = domain
    this.source = source
    this.tokens = tokenizeSignature(source)
  }

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1]!
  }

  private next(): Token {
    const t = this.peek()
    if (t.kind !== 'eof') this.pos++
    return t
  }

  private expect(value: string): Token {
    const t = this.next()
    if (t.value !== value) {
      throw new Error(`类型签名语法错误：期望 '${value}'，实际得到 '${t.value || 'EOF'}' in "${this.source}"`)
    }
    return t
  }

  private match(value: string): boolean {
    if (this.peek().value === value) {
      this.pos++
      return true
    }
    return false
  }

  /** 解析完整泛型子句：`[<TypeParams>](inputs): output`。 */
  parseClause(index: number): GenericClause {
    const typeParams: TypeParamDecl[] = []
    if (this.match('<')) {
      while (this.peek().value !== '>' && this.peek().kind !== 'eof') {
        const nameTok = this.next()
        if (nameTok.kind !== 'ident') {
          throw new Error(`类型参数名非法：'${nameTok.value}' in "${this.source}"`)
        }
        const decl = this.parseTypeParam(nameTok.value, typeParams.length)
        typeParams.push(decl)
        this.params.set(decl.name, decl)
        if (!this.match(',')) break
      }
      this.expect('>')
    }

    this.expect('(')
    const inputs: ClausePort[] = []
    let variadicInputs = false
    let argIndex = 0
    while (this.peek().value !== ')' && this.peek().kind !== 'eof') {
      const variadic = this.peek().kind === 'ellipsis'
      if (variadic) {
        this.next()
        variadicInputs = true
      }
      let key: string | undefined
      if (this.peek().kind === 'ident' && this.peek(1).value === ':') {
        key = this.next().value
        this.next()
      } else if (!variadic) {
        key = this.domain.defaultArgKeys[argIndex] ?? `p${argIndex}`
      }
      const type = this.parseTypeExpr()
      inputs.push({ ...(key !== undefined ? { key } : {}), type, ...(variadic ? { variadic: true } : {}) })
      argIndex++
      if (!this.match(',')) break
    }
    this.expect(')')

    this.expect(':')
    const outputs: ClausePort[] = []
    let variadicOutputs = false

    if (this.peek().value === '(') {
      this.next()
      while (this.peek().value !== ')' && this.peek().kind !== 'eof') {
        let key: string | undefined
        if (this.peek().kind === 'ident' && this.peek(1).value === ':') {
          key = this.next().value
          this.next()
        }
        const type = this.parseTypeExpr()
        outputs.push({ ...(key !== undefined ? { key } : {}), type })
        if (!this.match(',')) break
      }
      this.expect(')')
    } else {
      const ret = this.parseTypeExpr()
      if (ret.kind === 'void') {
        // 无输出端口
      } else if (ret.kind === 'tuple') {
        variadicOutputs = true
        outputs.push({ type: ret, variadic: true })
      } else {
        outputs.push({ type: ret })
      }
    }

    if (this.peek().kind !== 'eof') {
      throw new Error(`类型签名末尾存在多余标记 '${this.peek().value}' in "${this.source}"`)
    }

    const baseClause: GenericClause = {
      index,
      source: this.source,
      typeParams,
      inputs,
      outputs,
      variadicInputs,
      variadicOutputs,
      flags: 0,
    }
    const flags = this.domain.spec.classifyClauseFlags ? this.domain.spec.classifyClauseFlags(baseClause) : 0
    return flags === 0 ? baseClause : { ...baseClause, flags }
  }

  /** 解析单个泛型参数及其可选 `extends` 位掩码约束。 */
  private parseTypeParam(name: string, slot: number): TypeParamDecl {
    if (!this.match('extends')) {
      const axisIdx = this.domain.defaultParamAxis.get(name) ?? this.domain.spec.defaultFallbackAxis
      const axis = this.domain.axes[axisIdx]!
      return { slot, name, axis: axisIdx, mask: axis.defaultMask }
    }

    let chosenAxis = -1
    let mask = 0
    while (true) {
      const tok = this.next()
      const hit = this.resolveConstraintToken(tok)
      if (!hit) {
        throw new Error(`不支持的 extends 约束标记 '${tok.value}' in "${this.source}"`)
      }
      if (chosenAxis === -1) chosenAxis = hit.axis
      else if (chosenAxis !== hit.axis) {
        throw new Error(`类型参数 '${name}' 不能混用不同离散轴约束 in "${this.source}"`)
      }
      mask |= hit.mask
      if (!this.match('|')) break
    }
    return { slot, name, axis: chosenAxis, mask }
  }

  /** 将 `extends` 中的单个数字或标识符解析为归属轴与位掩码。 */
  private resolveConstraintToken(tok: Token): { axis: number; mask: number } | null {
    if (tok.kind === 'number') {
      const n = Number(tok.value)
      for (const axis of this.domain.axes) {
        const valIdx = axis.spec.parseNumericValue?.(n)
        if (valIdx !== null && valIdx !== undefined) {
          return { axis: axis.index, mask: indexToBit(valIdx) }
        }
      }
      return null
    }
    if (tok.kind === 'ident') {
      const hit = this.domain.axisTokenLookup.get(tok.value)
      if (hit) return hit
      for (const axis of this.domain.axes) {
        const m = axis.tokenMasks.get(tok.value)
        if (m !== undefined) return { axis: axis.index, mask: m }
      }
    }
    return null
  }

  /** 解析联合类型表达式（自动拍平嵌套联合分支）。 */
  private parseTypeExpr(): TypeExpr {
    const branches: TypeExpr[] = [this.parseAtomicType()]
    while (this.match('|')) {
      branches.push(this.parseAtomicType())
    }
    if (branches.length === 1) return branches[0]!
    const flat: TypeExpr[] = []
    for (const b of branches) {
      if (b.kind === 'union') flat.push(...b.branches)
      else flat.push(b)
    }
    return { kind: 'union', branches: flat }
  }

  /** 依据构造器规格与实参轴表达式构建通用 `product` 节点。 */
  private buildProduct(ctor: ConstructorSpec, providedAxes: ReadonlyMap<number, AxisExpr>): TypeExpr {
    const axes: AxisExpr[] = new Array(this.domain.axisCount)
    for (let i = 0; i < this.domain.axisCount; i++) {
      const provided = providedAxes.get(i)
      if (provided) {
        axes[i] = provided
      } else {
        const fixedVal = ctor.fixedAxisValues[i]!
        if (fixedVal >= 0) {
          axes[i] = { kind: 'axisConst', axis: i, valueIndex: fixedVal, bit: indexToBit(fixedVal) }
        } else {
          axes[i] = { kind: 'axisMask', axis: i, mask: ctor.fixedGuards[i]! }
        }
      }
    }
    return {
      kind: 'product',
      ctor: ctor.name,
      family: ctor.family,
      axes,
      guards: ctor.fixedGuards,
    }
  }

  /** 解析单个原子类型表达式（`void`、`Tuple`、裸值变量/关键字、领域注册构造器）。 */
  private parseAtomicType(): TypeExpr {
    const tok = this.next()
    if (tok.kind !== 'ident') {
      throw new Error(`期望类型名，实际得到 '${tok.value}' in "${this.source}"`)
    }
    const name = tok.value

    if (name === 'void') return { kind: 'void' }

    // 变长元组 Tuple<dim, elem>
    if (name === 'Tuple') {
      const variadic = this.domain.spec.variadic
      if (!variadic) {
        throw new Error(`当前领域 '${this.domain.spec.id}' 未启用变长 Tuple 端口 in "${this.source}"`)
      }
      this.expect('<')
      const dim = this.parseAxisExpr(variadic.dimAxis)
      this.expect(',')
      const elem = this.parseTypeExpr()
      this.expect('>')
      return { kind: 'tuple', dim, elem }
    }

    // 裸值类型参数引用（如 WGSL 中的 `T`）
    const bareAxis = this.domain.spec.bareValueAxis ?? -1
    const bareCtorName = this.domain.spec.bareValueCtor
    const param = this.params.get(name)
    if (param) {
      if (param.axis !== bareAxis || !bareCtorName) {
        throw new Error(`轴类型参数 '${name}' 不能直接作为值类型使用 in "${this.source}"`)
      }
      const bareCtor = this.domain.ctorsByName.get(bareCtorName)!
      return this.buildProduct(
        bareCtor,
        new Map([[bareAxis, { kind: 'axisVar', axis: bareAxis, slot: param.slot, name: param.name }]]),
      )
    }

    // 裸值关键字或别名（如 WGSL 中的 `f32` / `Num` / `Int`）
    if (bareAxis >= 0 && bareCtorName) {
      const axis = this.domain.axes[bareAxis]!
      const mask = axis.tokenMasks.get(name)
      if (mask !== undefined) {
        const bareCtor = this.domain.ctorsByName.get(bareCtorName)!
        const single = singleBitIndex(mask)
        const expr: AxisExpr =
          single >= 0
            ? { kind: 'axisConst', axis: bareAxis, valueIndex: single, bit: mask }
            : { kind: 'axisMask', axis: bareAxis, mask }
        return this.buildProduct(bareCtor, new Map([[bareAxis, expr]]))
      }
    }

    // 领域注册构造器（shorthand 或 generic）
    const ctor = this.domain.ctorsByName.get(name)
    if (ctor && ctor.syntax !== 'bare') {
      if (ctor.syntax === 'shorthand') {
        return this.buildProduct(ctor, new Map())
      }
      const argAxes = ctor.argAxes ?? []
      this.expect('<')
      const provided = new Map<number, AxisExpr>()
      for (let i = 0; i < argAxes.length; i++) {
        if (i > 0) this.expect(',')
        const axisIdx = argAxes[i]!
        provided.set(axisIdx, this.parseAxisExpr(axisIdx))
      }
      if (ctor.optionalTrailingConstAxis && this.match(',')) {
        const opt = ctor.optionalTrailingConstAxis
        const parsed = this.parseAxisExpr(opt.axis)
        const ok =
          parsed.kind === 'axisConst'
            ? (parsed.bit & opt.allowedMask) !== 0
            : parsed.kind === 'axisMask' && (parsed.mask & ~opt.allowedMask) === 0
        if (!ok) {
          throw new Error(`${opt.errorMessage} in "${this.source}"`)
        }
      }
      this.expect('>')
      return this.buildProduct(ctor, provided)
    }

    throw new Error(`未知类型 '${name}' in "${this.source}"`)
  }

  /** 按目标轴解析单个轴参数表达式（支持常量、轴参数变量或常量内联联合，禁止变量与常量混用）。 */
  private parseAxisExpr(expectedAxis: number): AxisExpr {
    const axis = this.domain.axes[expectedAxis]!
    let mask = 0
    let foundVar: TypeParamDecl | null = null
    let count = 0

    while (true) {
      const tok = this.next()
      count++
      if (tok.kind === 'number') {
        const valIdx = axis.spec.parseNumericValue?.(Number(tok.value))
        if (valIdx === null || valIdx === undefined) {
          throw new Error(`轴 '${axis.spec.name}' 不支持数值 '${tok.value}' in "${this.source}"`)
        }
        if (foundVar) {
          throw new Error(`类型参数 '${foundVar.name}' 不能与常量做内联联合 in "${this.source}"`)
        }
        mask |= indexToBit(valIdx)
      } else if (tok.kind === 'ident') {
        const param = this.params.get(tok.value)
        if (param) {
          if (param.axis !== expectedAxis) {
            throw new Error(`'${tok.value}' 不是 '${axis.spec.name}' 轴类型参数 in "${this.source}"`)
          }
          if (count > 1 || foundVar) {
            throw new Error(`类型参数 '${tok.value}' 不能与常量做内联联合 in "${this.source}"`)
          }
          foundVar = param
        } else {
          const m = axis.tokenMasks.get(tok.value)
          if (m === undefined) {
            throw new Error(`轴 '${axis.spec.name}' 未知标记 '${tok.value}' in "${this.source}"`)
          }
          if (foundVar) {
            throw new Error(`类型参数 '${foundVar.name}' 不能与常量做内联联合 in "${this.source}"`)
          }
          mask |= m
        }
      } else {
        throw new Error(`期望轴 '${axis.spec.name}' 表达式，实际得到 '${tok.value}' in "${this.source}"`)
      }
      if (!this.match('|')) break
    }

    if (foundVar) {
      return { kind: 'axisVar', axis: expectedAxis, slot: foundVar.slot, name: foundVar.name }
    }
    const single = singleBitIndex(mask)
    return single >= 0
      ? { kind: 'axisConst', axis: expectedAxis, valueIndex: single, bit: mask }
      : { kind: 'axisMask', axis: expectedAxis, mask }
  }
}

/** 按领域实例隔离的签名子句缓存（WeakMap 随领域自动回收）。 */
const domainClauseCaches = new WeakMap<CompiledDomain<string>, Map<string, GenericClause>>()

function cacheOf<TConcrete extends string>(domain: CompiledDomain<TConcrete>): Map<string, GenericClause> {
  const key = domain as unknown as CompiledDomain<string>
  let cache = domainClauseCaches.get(key)
  if (!cache) {
    cache = new Map()
    domainClauseCaches.set(key, cache)
  }
  return cache
}

/** 在指定领域下解析单条类 TS 泛型签名字符串（带缓存）。 */
export function parseClause<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  source: string,
  index = 0,
): GenericClause {
  const cache = cacheOf(domain)
  const key = `${index}|${source}`
  const hit = cache.get(key)
  if (hit) return hit
  const parsed = new DomainSignatureParser(domain, source).parseClause(index)
  cache.set(key, parsed)
  return parsed
}

/** 在指定领域下由一组签名字符串构造节点 `TypeScheme`。 */
export function parseScheme<TConcrete extends string>(
  domain: CompiledDomain<TConcrete>,
  sources: readonly string[],
  preferredFirst?: TConcrete,
): TypeScheme<TConcrete> {
  const clauses = sources.map((src, i) => parseClause(domain, src, i))
  if (clauses.length === 0) throw new Error('TypeScheme 至少需要一条签名子句')
  return {
    clauses,
    ...(preferredFirst !== undefined ? { preferredFirst } : {}),
  }
}

/** 判断类型方案是否仅含单条无泛型参数、无联合/多掩码分支的纯具体签名。 */
export function isSingleClauseConcrete<TConcrete extends string>(scheme: TypeScheme<TConcrete>): boolean {
  if (scheme.clauses.length !== 1) return false
  const c = scheme.clauses[0]!
  if (c.typeParams.length > 0) return false
  const isNonConcrete = (expr: TypeExpr): boolean => {
    switch (expr.kind) {
      case 'void':
        return false
      case 'product':
        return expr.axes.some(a => a.kind !== 'axisConst')
      case 'union':
        return true
      case 'tuple':
        return expr.dim.kind !== 'axisConst' || isNonConcrete(expr.elem)
    }
  }
  return ![...c.inputs, ...c.outputs].some(p => isNonConcrete(p.type))
}
