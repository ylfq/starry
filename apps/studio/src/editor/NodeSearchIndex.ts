/**
 * 节点库全文检索索引与 WGSL 运算符匹配模块。
 *
 * 将全量节点目录的分类兜底、泛型签名提取、符号别名解析、检索匹配与结果排序从
 * `NodeLibrary.vue` 视图组件中解耦，确保侧栏组件仅负责交互与渲染。
 */

import type { UiTipSpec } from '@starry/node-canvas'
import type { TypeExpr, TypeScheme } from '@starry/type-solver'
import {
  WGSL_AXIS_DIM,
  WGSL_AXIS_SCALAR,
  bitsToDims,
  bitsToScalars,
  wgslSolver,
} from '../adapters/wgslTypeDomain'
import {
  NODE_CATEGORIES,
  NODE_DOMAIN_BY_ID,
  aggregateKindOf,
  definitionOf,
  formatSignature,
  isAggregateAnchorKind,
  isAggregateKind,
  isAggregateOutputKind,
  isBuiltinAllowedInAggregate,
  nodeDefinitions,
  nodeEn,
  nodeKinds,
  nodeLabel,
  nodeSubtitle,
  wouldAggregateCreateCycle,
  type AggregateNodeDef,
  type Kind,
  type NodeCategorySpec,
  type NodeDefinition,
  type NodeDomainId,
  type PortType,
} from '../graph'
import { scalarWgsl, type ScalarType } from '../math'

/** 搜索输入中常见的全角或 Unicode 数学符号别名。 */
const SYMBOL_ALIASES: Readonly<Partial<Record<string, string>>> = {
  '−': '-',
  '×': '*',
  '÷': '/',
}

const PURE_OPERATOR_RE = /^[+*/%!~<>=&|^×÷−-]+$/
const SCALARS: readonly ScalarType[] = ['scalar', 'int', 'uint', 'bool']

/** 单个节点在检索索引中的预计算元数据。 */
export interface NodeSearchRecord {
  readonly kind: Kind
  /** 若该节点属于 WGSL 运算符/内建数学函数，记录其标准符号或函数名（如 `+`、`smoothstep`）。 */
  readonly operatorName: string | undefined
  /** 面向悬停提示展示的 WGSL 签名或泛型约束子句列表。 */
  readonly clauses: readonly string[]
  /** 合并后的小写检索语料。 */
  readonly haystack: string
}

/** 经筛选后供左侧节点库渲染的可见分类组。 */
export interface VisibleNodeCategory {
  readonly id: string
  readonly domain: NodeDomainId
  readonly name: string
  readonly shortName: string
  readonly accent: string
  readonly layout: 'list' | 'grid'
  readonly kinds: readonly Kind[]
}

/** 从 `TypeScheme` 提取可供全文检索命中的基础 WGSL 类型关键词。 */
function extractSchemeTokens(scheme: TypeScheme<PortType>): string[] {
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
          for (const branch of expr.branches) visit(branch)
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

/** 提取节点对应的 WGSL 泛型签名子句与附加检索词。 */
function buildLibraryMeta(def: NodeDefinition): {
  operatorName: string | undefined
  clauses: readonly string[]
  extraTokens: readonly string[]
} {
  const meta = def.library
  if (!meta) return { operatorName: undefined, clauses: [], extraTokens: [] }
  const clauses = def.isPolymorphic
    ? def.scheme.clauses.map(clause => wgslSolver.formatClause(clause))
    : [formatSignature(def.defaultSignature)]
  return {
    operatorName: meta.name,
    clauses,
    extraTokens: [meta.name, meta.group, ...clauses, ...extractSchemeTokens(def.scheme), ...(meta.search ?? [])],
  }
}

/** 兜底合并未显式归类的新增节点，保证全量节点库零遗漏。 */
const categorizedKinds = new Set<Kind>(NODE_CATEGORIES.flatMap(cat => cat.kinds))
const uncategorizedKinds = nodeKinds.filter(kind => !categorizedKinds.has(kind))

export const EFFECTIVE_NODE_CATEGORIES: readonly NodeCategorySpec[] =
  uncategorizedKinds.length > 0
    ? [
        ...NODE_CATEGORIES,
        {
          id: 'extra-uncategorized',
          domain: 'math',
          name: '扩展节点',
          shortName: '扩展',
          layout: 'list',
          defaultFoldedInAll: false,
          kinds: uncategorizedKinds,
        },
      ]
    : NODE_CATEGORIES

const libraryMetaByKind = new Map(nodeDefinitions.map(def => [def.kind, buildLibraryMeta(def)]))

/** 预构建的全量节点检索索引（模块初始化时一次性生成）。 */
const nodeSearchIndex = new Map<Kind, NodeSearchRecord>()
for (const cat of EFFECTIVE_NODE_CATEGORIES) {
  const dom = NODE_DOMAIN_BY_ID[cat.domain]
  for (const kind of cat.kinds) {
    const def = definitionOf(kind)
    const lib = libraryMetaByKind.get(kind)
    const haystack = [
      nodeLabel({ kind }),
      nodeEn({ kind }),
      nodeSubtitle({ kind }),
      kind,
      cat.name,
      dom.shortLabel,
      dom.label,
      def.formula ?? '',
      ...(lib?.extraTokens ?? []),
    ]
      .join(' ')
      .toLowerCase()
    nodeSearchIndex.set(kind, {
      kind,
      operatorName: lib?.operatorName,
      clauses: lib?.clauses ?? [],
      haystack,
    })
  }
}

/** 判断指定节点是否命中查询词；纯运算符查询采用精确符号匹配，避免误命中签名箭头。 */
export function matchesNodeQuery(kind: Kind, rawQuery: string): boolean {
  const normalized = rawQuery.trim().toLowerCase()
  if (!normalized) return true
  const record = nodeSearchIndex.get(kind)
  if (!record) return false
  const tokens = normalized.split(/\s+/)
  return tokens.every(token => {
    if (PURE_OPERATOR_RE.test(token)) {
      const symbol = SYMBOL_ALIASES[token] ?? token
      return record.operatorName === symbol
    }
    return record.haystack.includes(token)
  })
}

/** 按精确命中 > 前缀命中 > 包含命中对匹配节点排序。 */
function rankNodeMatch(kind: Kind, query: string): number {
  if (!query) return 0
  const label = nodeLabel({ kind }).toLowerCase()
  const en = nodeEn({ kind }).toLowerCase()
  const op = nodeSearchIndex.get(kind)?.operatorName?.toLowerCase() ?? ''
  if (label === query || op === query || kind.toLowerCase() === query) return -3
  if (label.startsWith(query) || op.startsWith(query) || en.startsWith(query)) return -2
  if (label.includes(query)) return -1
  return 0
}

/** 面向编辑模式筛选节点库时的自定义聚合节点上下文。 */
export interface AggregateLibraryQueryOptions {
  readonly docAggregates?: readonly AggregateNodeDef[]
  readonly libraryAggregates?: readonly AggregateNodeDef[]
  readonly activeAggregateId?: string | null
}

/** 构造动态自定义聚合节点的临时检索语料。 */
function matchesAggregateQuery(agg: AggregateNodeDef, rawQuery: string): boolean {
  const normalized = rawQuery.trim().toLowerCase()
  if (!normalized) return true
  const haystack = [
    agg.name,
    agg.en,
    agg.id,
    agg.description,
    '自定义',
    '自定义节点',
    'custom',
    'node',
    'subgraph',
    '聚合',
    ...agg.inputs.flatMap(p => [p.label, p.key, p.type]),
    ...agg.outputs.flatMap(p => [p.label, p.key, p.type]),
  ]
    .join(' ')
    .toLowerCase()
  return normalized.split(/\s+/).every(token => haystack.includes(token))
}

/** 按当前编辑模式（着色器编辑 / 聚合节点纯运算编辑）与查询词筛选可见节点分类。 */
export function filterNodeCategoriesForMode(
  rawQuery: string,
  mode: 'shader' | 'aggregate',
  options?: AggregateLibraryQueryOptions,
): readonly VisibleNodeCategory[] {
  const query = rawQuery.trim().toLowerCase()
  const result: VisibleNodeCategory[] = []

  for (const cat of EFFECTIVE_NODE_CATEGORIES) {
    if (mode === 'shader' && cat.id === 'io-aggregate') continue
    const allowedKinds =
      mode === 'aggregate'
        ? cat.kinds.filter(kind => isAggregateAnchorKind(kind) || isBuiltinAllowedInAggregate(kind))
        : cat.kinds
    if (allowedKinds.length === 0) continue

    let matched = query ? allowedKinds.filter(kind => matchesNodeQuery(kind, query)) : allowedKinds
    if (query && matched.length > 1) {
      matched = [...matched].sort((a, b) => rankNodeMatch(a, query) - rankNodeMatch(b, query))
    }
    if (matched.length > 0) {
      result.push({
        id: cat.id,
        domain: cat.domain,
        name: cat.name,
        shortName: cat.shortName,
        accent: NODE_DOMAIN_BY_ID[cat.domain].accent,
        layout: cat.layout,
        kinds: matched,
      })
    }
  }

  // 合并文档内自定义聚合节点与个人聚合库（文档内优先并去重）
  const mergedAggs: AggregateNodeDef[] = []
  const seen = new Set<string>()
  for (const agg of options?.docAggregates ?? []) {
    if (!seen.has(agg.id)) {
      seen.add(agg.id)
      mergedAggs.push(agg)
    }
  }
  for (const agg of options?.libraryAggregates ?? []) {
    if (!seen.has(agg.id)) {
      seen.add(agg.id)
      mergedAggs.push(agg)
    }
  }

  const activeId = mode === 'aggregate' ? (options?.activeAggregateId ?? null) : null
  const usableAggs = mergedAggs.filter(agg => {
    if (activeId && wouldAggregateCreateCycle(activeId, agg.id, mergedAggs)) return false
    return matchesAggregateQuery(agg, query)
  })

  if (usableAggs.length > 0) {
    result.push({
      id: 'custom-aggregate',
      domain: 'aggregate',
      name: '自定义节点',
      shortName: '自定义',
      accent: NODE_DOMAIN_BY_ID.aggregate.accent,
      layout: 'list',
      kinds: usableAggs.map(agg => aggregateKindOf(agg.id)),
    })
  }

  return result
}

/** 按查询词筛选并返回着色器模式下的非空分类列表。 */
export function filterNodeCategories(rawQuery: string): readonly VisibleNodeCategory[] {
  return filterNodeCategoriesForMode(rawQuery, 'shader')
}

/** 生成节点库按钮的结构化自定义悬停提示规格（含英文名徽章、WGSL 泛型签名、简介与右侧弹出定位）。 */
export function buildNodeLibraryTooltip(kind: Kind): UiTipSpec {
  const def = definitionOf(kind)
  const record = nodeSearchIndex.get(kind)
  const dynamicCode =
    isAggregateKind(kind) || isAggregateOutputKind(kind)
      ? formatSignature(def.defaultSignature)
      : record && record.clauses.length > 0
        ? record.clauses.join(' ; ')
        : undefined
  return {
    text: nodeLabel({ kind }),
    badge: nodeSubtitle({ kind }),
    accent: def.color,
    code: dynamicCode,
    description: def.description || undefined,
    hint: isAggregateKind(kind) ? '点击添加或拖入画布 · 双击节点进入编辑' : '点击添加或拖入画布',
    placement: 'right',
  }
}
