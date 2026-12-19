/**
 * 浏览器本地持久化的「个人自定义聚合节点库」。
 * 允许用户将任意纯运算聚合节点（连同其嵌套子聚合依赖）保存至本地库，
 * 并在任意着色器或其他聚合节点项目中一键复用与拖拽实例化。
 */

import { ref } from 'vue'
import {
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  type AggregateNodeDef,
} from '../graph'
import { isValidAggregateDefs } from './DocumentCodec'

const LIBRARY_STORAGE_KEY = 'starry.aggregates.library.v1'

function loadInitialLibrary(): AggregateNodeDef[] {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (isValidAggregateDefs(parsed)) {
      return parsed.map(cloneAggregateDef)
    }
  } catch {
    /* 忽略受限或损坏的本地聚合库存储 */
  }
  return []
}

function persistLibrary(list: readonly AggregateNodeDef[]): void {
  try {
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* 忽略无痕/配额不足写入失败 */
  }
}

/** 响应式个人自定义聚合节点库列表（全局单例，跨项目共享）。 */
export const savedAggregateLibrary = ref<AggregateNodeDef[]>(loadInitialLibrary())

/** 将指定聚合节点及其全部嵌套子聚合依赖保存到个人聚合库（同 ID 覆盖更新）。 */
export function saveAggregateDefToLibrary(
  root: AggregateNodeDef,
  allSourceAggregates: readonly AggregateNodeDef[],
): void {
  const orderedIds = collectTransitiveAggregateIds([root.id], allSourceAggregates)
  const sourceById = new Map(allSourceAggregates.map(a => [a.id, a]))
  const nextMap = new Map(savedAggregateLibrary.value.map(a => [a.id, cloneAggregateDef(a)]))

  for (const id of orderedIds) {
    const def = sourceById.get(id)
    if (def) nextMap.set(id, cloneAggregateDef(def))
  }
  nextMap.set(root.id, cloneAggregateDef(root))

  const nextList = [...nextMap.values()]
  savedAggregateLibrary.value = nextList
  persistLibrary(nextList)
}

/** 从个人聚合库删除指定 ID 的自定义聚合节点。 */
export function removeAggregateDefFromLibrary(id: string): void {
  const next = savedAggregateLibrary.value.filter(a => a.id !== id)
  if (next.length === savedAggregateLibrary.value.length) return
  savedAggregateLibrary.value = next
  persistLibrary(next)
}
