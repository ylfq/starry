/**
 * 浏览器本地持久化的「个人自定义聚合节点库」。
 * 允许用户将任意纯运算聚合节点（连同其嵌套子聚合依赖）保存至本地库，
 * 并在任意着色器或其他聚合节点项目中一键复用与拖拽实例化。
 * 持久化载荷携带发布版本号标记，仅当全部自定义节点及子图通过严格检查时才加载。
 */

import { ref } from 'vue'
import {
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  type AggregateNodeDef,
} from '../../graph'
import { parseAggregateLibraryDetailed, serializeAggregateLibrary } from './DocumentCodec'
import { MAX_AGGREGATES } from './DocumentLimits'

const LIBRARY_STORAGE_KEY = 'starry.aggregates.library.v1'
const LIBRARY_BACKUP_KEY = 'starry.aggregates.library.incompatible-backup.v1'

function persistLibrary(list: readonly AggregateNodeDef[]): boolean {
  try {
    localStorage.setItem(LIBRARY_STORAGE_KEY, serializeAggregateLibrary(list))
    return true
  } catch {
    return false
  }
}

function loadInitialLibrary(): AggregateNodeDef[] {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(LIBRARY_STORAGE_KEY)
  } catch {
    return []
  }
  if (!raw) return []

  const parsed = parseAggregateLibraryDetailed(raw)
  if (parsed.ok) {
    if (parsed.converted) {
      persistLibrary(parsed.aggregates)
    }
    return parsed.aggregates
  }

  try {
    localStorage.setItem(LIBRARY_BACKUP_KEY, raw)
  } catch {
    /* 忽略受限存储写入失败 */
  }
  return []
}

/** 响应式个人自定义聚合节点库列表（全局单例，跨项目共享）。 */
export const savedAggregateLibrary = ref<AggregateNodeDef[]>(loadInitialLibrary())

/** 将指定聚合节点及其全部嵌套子聚合依赖保存到个人聚合库（同 ID 覆盖更新；严格执行上限与存储写入结果反馈）。 */
export function saveAggregateDefToLibrary(
  root: AggregateNodeDef,
  allSourceAggregates: readonly AggregateNodeDef[],
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const orderedIds = collectTransitiveAggregateIds([root.id], allSourceAggregates)
  const sourceById = new Map(allSourceAggregates.map(a => [a.id, a]))
  const nextMap = new Map(savedAggregateLibrary.value.map(a => [a.id, cloneAggregateDef(a)]))

  for (const id of orderedIds) {
    const def = sourceById.get(id)
    if (def) nextMap.set(id, cloneAggregateDef(def))
  }
  nextMap.set(root.id, cloneAggregateDef(root))

  const nextList = [...nextMap.values()]
  if (nextList.length > MAX_AGGREGATES) {
    return {
      ok: false,
      reason: `个人自定义节点库已达上限（${MAX_AGGREGATES} 个），请先清理旧条目后再保存`,
    }
  }
  if (!persistLibrary(nextList)) {
    return {
      ok: false,
      reason: '浏览器本地存储空间不足或被禁用，无法保存到个人自定义节点库',
    }
  }
  savedAggregateLibrary.value = nextList
  return { ok: true }
}

/** 从个人聚合库删除指定 ID 的自定义聚合节点。 */
export function removeAggregateDefFromLibrary(id: string): void {
  const next = savedAggregateLibrary.value.filter(a => a.id !== id)
  if (next.length === savedAggregateLibrary.value.length) return
  savedAggregateLibrary.value = next
  persistLibrary(next)
}
