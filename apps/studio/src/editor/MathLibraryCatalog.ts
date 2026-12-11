/**
 * WGSL 运算库目录索引与检索器。
 * 将节点目录中标记 `library` 的多态概念节点聚合为单一检索条目，
 * 提取泛型签名子句、端口摘要与全文检索词表，支持按数学符号、WGSL 类型与中文名称过滤。
 */

import type { GenericClause, TypeExpr, TypeScheme } from '@starry/type-solver'
import {
  WGSL_AXIS_DIM,
  WGSL_AXIS_SCALAR,
  bitsToDims,
  bitsToScalars,
  wgslSolver,
} from '../adapters/wgslTypeDomain'
import { formatSignature, nodeDefinitions, type Kind, type NodeDefinition, type PortType } from '../graph'
import { scalarWgsl, type ScalarType } from '../math'

/** 搜索输入中常见的全角或 Unicode 数学符号别名。 */
const symbolAliases: Partial<Record<string, string>> = {
  '−': '-',
  '×': '*',
  '÷': '/',
}

/** 运算库详情中展示的单个输入/输出端口摘要。 */
export interface MathPortSummary {
  key?: string
  label: string
  type: TypeExpr
  clause: GenericClause
  variadic?: boolean
}

/** 运算库中的单个聚合节点条目。 */
export interface MathItem {
  /** 条目唯一标识（每个概念节点对应一条聚合条目）。 */
  key: Kind
  kind: Kind
  name: string
  group: string
  /** 类 TS 冒号风格泛型签名子句列表（多态节点直接展示泛型签名，不平铺展开内部重载）。 */
  clauses: readonly string[]
  /** 合并后的单行签名文本（用于检索与简略展示）。 */
  signature: string
  scheme: TypeScheme<PortType>
  inputs: readonly MathPortSummary[]
  outputs: readonly MathPortSummary[]
  polymorphic: boolean
  label: string
  component: boolean
  quickSearch: boolean
  search: string
}

/** 组合与拆分组件在运算库中的专属分类名称。 */
export const componentGroup = '组合与拆分'

const SCALARS: readonly ScalarType[] = ['scalar', 'int', 'uint', 'bool']

/** 从 `TypeScheme` 提取可供全文搜索命中的基础类型关键词（无需展开全部重载签名）。 */
function schemeSearchTokens(scheme: TypeScheme<PortType>): string[] {
  const tokens = new Set<string>()
  for (const clause of scheme.clauses) {
    tokens.add(wgslSolver.formatClause(clause))
    for (const tp of clause.typeParams) {
      if (tp.axis === WGSL_AXIS_DIM) {
        for (const d of bitsToDims(tp.mask)) {
          if (d >= 2) tokens.add(`vec${d}`)
        }
      } else if (tp.axis === WGSL_AXIS_SCALAR) {
        for (const s of bitsToScalars(tp.mask)) {
          tokens.add(scalarWgsl[s])
          if (s === 'int') tokens.add('ivec')
          if (s === 'uint') tokens.add('uvec')
          if (s === 'bool') tokens.add('bvec')
        }
      }
    }
    const visit = (expr: TypeExpr): void => {
      switch (expr.kind) {
        case 'product': {
          const dimAxis = expr.axes[WGSL_AXIS_DIM]!
          const scalarAxis = expr.axes[WGSL_AXIS_SCALAR]!
          if (expr.ctor === 'mat' || expr.ctor.startsWith('mat')) {
            tokens.add('mat')
            if (dimAxis.kind === 'axisConst') tokens.add(`mat${dimAxis.valueIndex + 1}`)
            else tokens.add('mat2 mat3 mat4')
          } else if (expr.ctor === 'scalar') {
            if (scalarAxis.kind === 'axisConst') tokens.add(scalarWgsl[SCALARS[scalarAxis.valueIndex]!])
          } else {
            tokens.add('vec vecN')
            if (dimAxis.kind === 'axisConst' && dimAxis.valueIndex >= 1) tokens.add(`vec${dimAxis.valueIndex + 1}`)
            if (scalarAxis.kind === 'axisConst') tokens.add(scalarWgsl[SCALARS[scalarAxis.valueIndex]!])
          }
          break
        }
        case 'union':
          for (const b of expr.branches) visit(b)
          break
        case 'tuple':
          visit(expr.elem)
          break
      }
    }
    for (const p of clause.inputs) visit(p.type)
    for (const p of clause.outputs) visit(p.type)
  }
  return [...tokens]
}

/** 基于主签名子句与默认具体签名提取可读的输入/输出端口摘要列表。 */
function buildPortSummaries(def: NodeDefinition): { inputs: MathPortSummary[]; outputs: MathPortSummary[] } {
  const primary = def.scheme.clauses[0]!
  const defaultSig = def.defaultSignature
  const inputs: MathPortSummary[] = primary.inputs.map((port, i) => {
    const label = port.variadic
      ? port.type.kind === 'tuple' && port.type.elem.kind === 'product' && port.type.elem.ctor.startsWith('vec')
        ? '列向量'
        : '分量'
      : (defaultSig.inputs.find(p => p.key === port.key)?.label ?? port.key?.toUpperCase() ?? `参数 ${i + 1}`)
    return {
      ...(port.key !== undefined ? { key: port.key } : {}),
      label,
      type: port.type,
      clause: primary,
      ...(port.variadic ? { variadic: true } : {}),
    }
  })

  const outputs: MathPortSummary[] = primary.outputs.map((port, i) => {
    const label = port.variadic
      ? port.type.kind === 'tuple' && port.type.elem.kind === 'product' && port.type.elem.ctor.startsWith('vec')
        ? '列向量'
        : '分量'
      : (defaultSig.outputs.find(p => p.key === port.key)?.label ?? (i === 0 ? '输出' : (port.key ?? `输出 ${i + 1}`)))
    return {
      ...(port.key !== undefined ? { key: port.key } : {}),
      label,
      type: port.type,
      clause: primary,
      ...(port.variadic ? { variadic: true } : {}),
    }
  })

  return { inputs, outputs }
}

/** 将单个节点定义转换为运算库展示条目。 */
function buildItem(def: NodeDefinition): MathItem {
  const meta = def.library!
  const polymorphic = def.isPolymorphic
  const clauses = polymorphic
    ? def.scheme.clauses.map(c => wgslSolver.formatClause(c))
    : [formatSignature(def.defaultSignature)]
  const signature = clauses.join(' ; ')
  const { inputs, outputs } = buildPortSummaries(def)

  const search = [
    meta.name,
    def.kind,
    def.label,
    def.en,
    signature,
    ...schemeSearchTokens(def.scheme),
    meta.group,
    ...(meta.search ?? []),
  ]
    .join(' ')
    .toLowerCase()

  return {
    key: def.kind,
    kind: def.kind,
    name: meta.name,
    group: meta.group,
    clauses,
    signature,
    scheme: def.scheme,
    inputs,
    outputs,
    polymorphic,
    label: def.label,
    component: Boolean(meta.component),
    quickSearch: meta.quickSearch ?? true,
    search,
  }
}

/** 全部支持进入 WGSL 运算库的聚合条目列表。 */
export const mathItems: MathItem[] = nodeDefinitions.filter(def => def.library).map(buildItem)

/** 运算库内所有不重复的分类名称（保持注册顺序）。 */
export const mathGroups = [...new Set(mathItems.map(x => x.group))]

/** 匹配查询词：纯运算符符号按精确名称匹配，避免 `-`/`>` 等符号误命中签名中的箭头。 */
export function matchesMath(item: MathItem, query: string): boolean {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every(term => {
      if (/^[+*/%!~<>=&|^×÷−-]+$/.test(term)) {
        const symbol = symbolAliases[term] ?? term
        return item.name === symbol
      }
      return item.search.includes(term) || item.group === term
    })
}
