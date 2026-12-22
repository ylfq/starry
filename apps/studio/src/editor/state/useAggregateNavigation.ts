/**
 * 自定义聚合节点钻取导航栈、面包屑路径与全局运行时聚合注册表同步切片。
 * 维护着色器主图与任意层级聚合子图之间的切换上下文，并在文档/聚合库变动时保持同步刷新。
 */

import { computed, ref, watch, type Ref } from 'vue'
import {
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  getAggregateRegistryVersion,
  pruneInvalidEdges,
  setActiveAggregateInterface,
  syncAggregateRegistry,
  withAggregateInterface,
  type AggregateNodeDef,
  type Graph,
} from '../../graph'
import { savedAggregateLibrary } from '../document/AggregateLibraryStore'
import type { DocumentMode, DocumentState } from '../document/DocumentCodec'
import type { EditBreadcrumbItem } from './helpers'

/** 聚合节点钻取导航切片所需的文档状态与图切换回调依赖。 */
export interface AggregateNavigationDeps {
  readonly doc: Ref<DocumentState>
  readonly onGraphSwitched: (nextGraph: Graph) => void
}

/** 管理钻取编辑栈、聚合上下文切换、运行时注册表同步与跨图失效连线修剪。 */
export function useAggregateNavigation({ doc, onGraphSwitched }: AggregateNavigationDeps) {
  /** 合并当前文档聚合节点与个人本地聚合库（文档内同 ID 定义优先），确保拖拽预览和检索始终可用。 */
  const availableAggregates = computed<readonly AggregateNodeDef[]>(() => {
    const byId = new Map<string, AggregateNodeDef>()
    for (const libItem of savedAggregateLibrary.value) {
      byId.set(libItem.id, libItem)
    }
    for (const docItem of doc.value.aggregates ?? []) {
      byId.set(docItem.id, docItem)
    }
    return [...byId.values()]
  })

  const docAggregates = computed<readonly AggregateNodeDef[]>(() => doc.value.aggregates ?? [])
  const libraryAggregates = computed<readonly AggregateNodeDef[]>(() => savedAggregateLibrary.value)
  const docMode = computed<DocumentMode>(() => (doc.value.mode === 'aggregate' ? 'aggregate' : 'shader'))

  /** 钻取编辑栈：空栈表示正在编辑着色器主图；栈顶为当前正在编辑的聚合节点 ID。 */
  const editStack = ref<string[]>(
    doc.value.mode === 'aggregate' && doc.value.rootAggregateId ? [doc.value.rootAggregateId] : [],
  )

  const activeAggregateId = computed<string | null>(() => editStack.value.at(-1) ?? null)
  const activeMode = computed<DocumentMode>(() => (activeAggregateId.value ? 'aggregate' : 'shader'))
  const activeAggregate = computed<AggregateNodeDef | null>(() => {
    const id = activeAggregateId.value
    if (!id) return null
    return docAggregates.value.find(a => a.id === id) ?? null
  })

  const graph = computed<Graph>(() => activeAggregate.value?.graph ?? doc.value.graph)
  const registryTick = ref(0)

  function syncRuntimeRegistry(): void {
    syncAggregateRegistry(availableAggregates.value)
    setActiveAggregateInterface(activeAggregate.value)
    registryTick.value = getAggregateRegistryVersion()
  }

  // 立即同步一次，并在文档聚合表、个人聚合库或当前活动聚合节点变动时即时刷新运行时注册表
  syncRuntimeRegistry()
  watch([availableAggregates, activeAggregate], syncRuntimeRegistry, { flush: 'sync', deep: true })

  // 当文档切换或撤销/重做导致编辑栈中的聚合节点不存在时，安全回退到合法栈前缀
  watch(
    [doc, docAggregates],
    () => {
      const ids = new Set(docAggregates.value.map(a => a.id))
      const validStack = editStack.value.filter(id => ids.has(id))
      if (doc.value.mode === 'aggregate') {
        const rootId = doc.value.rootAggregateId
        if (rootId && ids.has(rootId)) {
          editStack.value = validStack.length > 0 && validStack[0] === rootId ? validStack : [rootId]
        } else if (docAggregates.value[0]) {
          editStack.value = [docAggregates.value[0].id]
        } else {
          editStack.value = []
        }
      } else if (validStack.length !== editStack.value.length) {
        editStack.value = validStack
      }
      syncRuntimeRegistry()
    },
    { flush: 'sync' },
  )

  const editBreadcrumbs = computed<readonly EditBreadcrumbItem[]>(() => {
    const items: EditBreadcrumbItem[] = []
    if (docMode.value === 'shader') {
      items.push({ id: null, label: doc.value.name || '着色器主图', depth: 0 })
    }
    for (let i = 0; i < editStack.value.length; i++) {
      const id = editStack.value[i]!
      const def = docAggregates.value.find(a => a.id === id)
      items.push({
        id,
        label: def?.name ?? id,
        depth: docMode.value === 'shader' ? i + 1 : i,
      })
    }
    return items
  })

  const canExitAggregate = computed(() => activeMode.value === 'aggregate' && editBreadcrumbs.value.length > 1)

  /** 枚举文档中所有节点图（着色器主图 + 每个聚合节点子图），便于端口变更时全局同步迁移。 */
  function allDocumentGraphs(): { graph: Graph; ownerAggregate: AggregateNodeDef | null }[] {
    const list: { graph: Graph; ownerAggregate: AggregateNodeDef | null }[] = []
    if (docMode.value === 'shader') {
      list.push({ graph: doc.value.graph, ownerAggregate: null })
    }
    for (const agg of doc.value.aggregates ?? []) {
      list.push({ graph: agg.graph, ownerAggregate: agg })
    }
    return list
  }

  /** 对文档中全部受影响图执行失效连线修剪。 */
  function pruneAllDocumentGraphs(): void {
    syncRuntimeRegistry()
    if (docMode.value === 'shader') {
      doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    for (const agg of doc.value.aggregates ?? []) {
      agg.graph.edges = withAggregateInterface(agg, () => pruneInvalidEdges(agg.graph))
    }
  }

  /** 确保目标聚合节点（及其传递嵌套依赖）已写入当前文档的 `doc.aggregates` 中，保证项目自包含。 */
  function ensureAggregateInDoc(aggId: string): AggregateNodeDef | null {
    const existing = doc.value.aggregates?.find(a => a.id === aggId)
    if (existing) return existing
    const orderedIds = collectTransitiveAggregateIds([aggId], availableAggregates.value)
    const sourceById = new Map(availableAggregates.value.map(a => [a.id, a]))
    if (!sourceById.has(aggId)) return null

    doc.value.aggregates ??= []
    const existingIds = new Set(doc.value.aggregates.map(a => a.id))
    for (const id of orderedIds) {
      if (!existingIds.has(id)) {
        const src = sourceById.get(id)
        if (src) {
          doc.value.aggregates.push(cloneAggregateDef(src))
          existingIds.add(id)
        }
      }
    }
    syncRuntimeRegistry()
    return doc.value.aggregates.find(a => a.id === aggId) ?? null
  }

  /** 钻取进入指定自定义聚合节点的内部纯运算子图。 */
  function enterAggregate(id: string): boolean {
    const target = ensureAggregateInDoc(id)
    if (!target) return false
    const existingIdx = editStack.value.indexOf(id)
    if (existingIdx >= 0) {
      editStack.value = editStack.value.slice(0, existingIdx + 1)
    } else {
      editStack.value = [...editStack.value, id]
    }
    syncRuntimeRegistry()
    onGraphSwitched(target.graph)
    return true
  }

  /** 返回上一级画布或跳转到面包屑指定层级（`depth === 0` 在着色器模式下回到着色器主图）。 */
  function exitAggregate(toDepth?: number): void {
    const minLen = docMode.value === 'aggregate' ? 1 : 0
    let targetLen: number
    if (toDepth === undefined) {
      targetLen = Math.max(minLen, editStack.value.length - 1)
    } else {
      targetLen = docMode.value === 'shader' ? Math.max(0, toDepth) : Math.max(1, toDepth + 1)
    }
    if (targetLen === editStack.value.length) return
    editStack.value = editStack.value.slice(0, targetLen)
    syncRuntimeRegistry()
    onGraphSwitched(graph.value)
  }

  return {
    availableAggregates,
    docAggregates,
    libraryAggregates,
    docMode,
    editStack,
    activeAggregateId,
    activeMode,
    activeAggregate,
    graph,
    registryTick,
    editBreadcrumbs,
    canExitAggregate,
    syncRuntimeRegistry,
    allDocumentGraphs,
    pruneAllDocumentGraphs,
    ensureAggregateInDoc,
    enterAggregate,
    exitAggregate,
  }
}
