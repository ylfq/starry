/**
 * 自定义聚合节点纯运算白名单、嵌套依赖收集与有向无环图（DAG）校验模块。
 */

import type { Graph, Kind } from '../GraphTypes'
import { isBuiltinAllowedInAggregate } from '../NodeTaxonomy'
import {
  aggregateIdFromKind,
  isAggregateAnchorKind,
  isAggregateKind,
  type AggregateNodeDef,
} from './AggregateModel'

/** 收集聚合节点子图中直接引用的所有子聚合节点 ID 集合。 */
function directAggregateDependencies(graph: Graph): Set<string> {
  const deps = new Set<string>()
  for (const node of graph.nodes) {
    if (isAggregateKind(node.kind)) {
      deps.add(aggregateIdFromKind(node.kind))
    }
  }
  return deps
}

/** 收集某聚合节点及其全部传递依赖的子聚合节点 ID（按拓扑深度由浅入深去重返回）。 */
export function collectTransitiveAggregateIds(
  rootIds: Iterable<string>,
  allAggregates: readonly AggregateNodeDef[],
): string[] {
  const byId = new Map(allAggregates.map(a => [a.id, a]))
  const visited = new Set<string>()
  const ordered: string[] = []
  const visit = (id: string): void => {
    if (visited.has(id)) return
    visited.add(id)
    const def = byId.get(id)
    if (!def) return
    for (const depId of directAggregateDependencies(def.graph)) {
      visit(depId)
    }
    ordered.push(id)
  }
  for (const id of rootIds) visit(id)
  return ordered
}

/** 判断在 `parentId` 内部嵌套调用 `candidateChildId` 是否会产生直接或间接循环引用。 */
export function wouldAggregateCreateCycle(
  parentId: string,
  candidateChildId: string,
  allAggregates: readonly AggregateNodeDef[],
): boolean {
  if (parentId === candidateChildId) return true
  const byId = new Map(allAggregates.map(a => [a.id, a]))
  const visited = new Set<string>()
  const stack = [candidateChildId]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur === parentId) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    const def = byId.get(cur)
    if (!def) continue
    for (const dep of directAggregateDependencies(def.graph)) {
      stack.push(dep)
    }
  }
  return false
}

/** 校验整组聚合节点定义之间是否严格无循环引用（DAG）。 */
export function validateAggregateDag(aggregates: readonly AggregateNodeDef[]): boolean {
  const byId = new Map(aggregates.map(a => [a.id, a]))
  const state = new Map<string, 1 | 2>() // 1 = 正在访问（在当前递归栈中），2 = 已完成无环确认
  const dfs = (id: string): boolean => {
    const st = state.get(id)
    if (st === 1) return false
    if (st === 2) return true
    state.set(id, 1)
    const def = byId.get(id)
    if (def) {
      for (const dep of directAggregateDependencies(def.graph)) {
        if (!byId.has(dep) || !dfs(dep)) return false
      }
    }
    state.set(id, 2)
    return true
  }
  for (const agg of aggregates) {
    if (!dfs(agg.id)) return false
  }
  return true
}

/**
 * 判断指定节点类型 `kind` 是否允许出现在聚合节点子图中：
 * - 允许专属 `aggregateInput` / `aggregateOutput` 锚点节点；
 * - 允许白名单内的纯计算内建节点（严禁着色器输入/输出/几何/贴图/导数/材质着色器）；
 * - 允许嵌套无循环引用的其他自定义聚合节点。
 */
export function isAllowedInAggregate(
  kind: Kind,
  currentAggregateId?: string,
  allAggregates?: readonly AggregateNodeDef[],
): boolean {
  if (isAggregateAnchorKind(kind)) return true
  if (isAggregateKind(kind)) {
    const childId = aggregateIdFromKind(kind)
    if (!childId) return false
    if (currentAggregateId && allAggregates) {
      return !wouldAggregateCreateCycle(currentAggregateId, childId, allAggregates)
    }
    return currentAggregateId ? childId !== currentAggregateId : true
  }
  return isBuiltinAllowedInAggregate(kind)
}
