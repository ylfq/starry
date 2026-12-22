/**
 * 自定义聚合节点定义 CRUD、输入/输出端口接口管理、跨图实例同步迁移与个人聚合库持久化命令切片。
 */

import type { ComputedRef, Ref } from 'vue'
import {
  AGGREGATE_COLOR_PRESETS,
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  adaptAggregatePortDefault,
  aggregateKindOf,
  cloneAggregateDef,
  createStarterAggregateDef,
  defaultUniformValueForType,
  isAggregatePortMathType,
  nodeSignature,
  normalizePreviewSource,
  pruneInvalidEdges,
  uniqueAggregatePortKey,
  type AggregateNodeDef,
  type AggregatePortDef,
  type AggregatePreviewSource,
  type Graph,
  type MaterialUniformValue,
  type ParamValue,
} from '../../graph'
import type { MathType } from '../../math'
import {
  removeAggregateDefFromLibrary,
  saveAggregateDefToLibrary,
} from '../document/AggregateLibraryStore'
import type { DocumentState } from '../document/DocumentCodec'
import { MAX_AGGREGATE_PORTS, MAX_AGGREGATES } from '../document/DocumentLimits'
import {
  applyLockedNodeSignature,
  makeShortUid,
  portDefaultToNodeParam,
  sameParamValue,
} from './helpers'

/** 自定义聚合节点命令切片所需的响应式状态与跨图协作依赖。 */
export interface AggregateCommandsDeps {
  readonly doc: Ref<DocumentState>
  readonly graph: ComputedRef<Graph>
  readonly docAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly libraryAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly availableAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly activeAggregate: ComputedRef<AggregateNodeDef | null>
  readonly editStack: Ref<string[]>
  readonly remember: (key?: string) => void
  readonly syncRuntimeRegistry: () => void
  readonly allDocumentGraphs: () => { graph: Graph; ownerAggregate: AggregateNodeDef | null }[]
  readonly pruneAllDocumentGraphs: () => void
  readonly enterAggregate: (id: string) => boolean
}

/** 管理自定义聚合节点的创建、复制、元数据更新、端口增删改排及个人聚合库导入导出。 */
export function useAggregateCommands({
  doc,
  graph,
  docAggregates,
  libraryAggregates,
  availableAggregates,
  activeAggregate,
  editStack,
  remember,
  syncRuntimeRegistry,
  allDocumentGraphs,
  pruneAllDocumentGraphs,
  enterAggregate,
}: AggregateCommandsDeps) {
  /** 新建自定义纯运算聚合节点并可选立即进入其内部画布编辑（达项目上限时返回 `null`）。 */
  function createAggregate(init?: { name?: string; empty?: boolean; enter?: boolean }): AggregateNodeDef | null {
    if (docAggregates.value.length >= MAX_AGGREGATES) return null
    const existingNames = new Set(docAggregates.value.map(a => a.name))
    const baseName = init?.name?.trim() || '自定义节点'
    let name = baseName
    let idx = 2
    while (existingNames.has(name)) name = `${baseName} ${idx++}`
    const color = AGGREGATE_COLOR_PRESETS[docAggregates.value.length % AGGREGATE_COLOR_PRESETS.length]!
    const created = createStarterAggregateDef({
      name,
      en: `Custom Node ${docAggregates.value.length + 1}`,
      color,
      ...(init?.empty !== undefined ? { empty: init.empty } : {}),
    })

    remember()
    doc.value.aggregates ??= []
    doc.value.aggregates.push(created)
    syncRuntimeRegistry()
    if (init?.enter !== false) {
      enterAggregate(created.id)
    }
    return created
  }

  /** 复制指定聚合节点定义（深拷贝内部子图并分配新唯一 ID；达上限时返回 `null`）。 */
  function duplicateAggregate(id: string): AggregateNodeDef | null {
    if (docAggregates.value.length >= MAX_AGGREGATES) return null
    const source = docAggregates.value.find(a => a.id === id) ?? libraryAggregates.value.find(a => a.id === id)
    if (!source) return null
    const copy = cloneAggregateDef(source)
    copy.id = makeShortUid('agg')
    copy.name = `${source.name} 副本`.slice(0, 60)

    remember()
    doc.value.aggregates ??= []
    doc.value.aggregates.push(copy)
    syncRuntimeRegistry()
    return copy
  }

  /** 更新聚合节点元数据（名称、英文短标识、说明、主题色）。 */
  function updateAggregateMeta(
    id: string,
    patch: { name?: string; en?: string; description?: string; color?: string },
  ): void {
    const def = doc.value.aggregates?.find(a => a.id === id)
    if (!def) return
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 60) || def.name : def.name
    const nextEn = patch.en !== undefined ? patch.en.trim().slice(0, 40) : def.en
    const nextDesc = patch.description !== undefined ? patch.description.trim().slice(0, 240) : def.description
    const nextColor =
      patch.color !== undefined && /^#[0-9a-f]{6}$/i.test(patch.color) ? patch.color : def.color

    if (nextName === def.name && nextEn === def.en && nextDesc === def.description && nextColor === def.color) return
    remember()
    def.name = nextName
    if (nextEn) def.en = nextEn
    else delete def.en
    if (nextDesc) def.description = nextDesc
    else delete def.description
    if (nextColor) def.color = nextColor
    if (doc.value.mode === 'aggregate' && doc.value.rootAggregateId === id) {
      doc.value.name = nextName
    }
    syncRuntimeRegistry()
  }

  /** 删除项目中的自定义聚合节点，并安全清理所有引用该节点的实例与连线。 */
  function deleteAggregate(id: string): boolean {
    if (doc.value.mode === 'aggregate' && doc.value.rootAggregateId === id) return false
    const list = doc.value.aggregates
    if (!list) return false
    const idx = list.findIndex(a => a.id === id)
    if (idx < 0) return false

    remember()
    list.splice(idx, 1)
    if (list.length === 0) delete doc.value.aggregates

    const targetKind = aggregateKindOf(id)
    for (const item of allDocumentGraphs()) {
      const removedIds = new Set(item.graph.nodes.filter(n => n.kind === targetKind).map(n => n.id))
      if (removedIds.size > 0) {
        item.graph.nodes = item.graph.nodes.filter(n => !removedIds.has(n.id))
        item.graph.edges = item.graph.edges.filter(e => !removedIds.has(e.from) && !removedIds.has(e.to))
      }
    }

    const stackIdx = editStack.value.indexOf(id)
    if (stackIdx >= 0) {
      editStack.value = editStack.value.slice(0, stackIdx)
    }
    pruneAllDocumentGraphs()
    return true
  }

  /** 为单个「自定义输入」节点绑定当前自定义节点的声明输入端口，并自动锁定其输出类型。 */
  function bindNodeAggregateInput(nodeId: string, portKey: string): void {
    const activeAgg = activeAggregate.value
    const node = graph.value.nodes.find(n => n.id === nodeId)
    if (!activeAgg || !node || node.kind !== AGGREGATE_INPUT_KIND) return

    const port = portKey ? activeAgg.inputs.find(p => p.key === portKey) : undefined
    const nextKey = port ? port.key : ''
    const nextType: MathType = port ? port.type : 'scalar'
    if (node.params.portKey === nextKey && nodeSignature(node).id === nextType) return

    remember()
    node.params = { portKey: nextKey }
    applyLockedNodeSignature(node, nextType)
    graph.value.edges = pruneInvalidEdges(graph.value)
  }

  /** 为聚合节点新增输入或输出端口（自动同步所有外部实例默认参数与未绑定输入选择器）。 */
  function addAggregatePort(
    aggId: string,
    direction: 'input' | 'output',
    init?: { key?: string; label?: string; type?: MathType },
  ): string | null {
    const def = doc.value.aggregates?.find(a => a.id === aggId)
    if (!def) return null
    const list = direction === 'input' ? def.inputs : def.outputs
    if (list.length >= MAX_AGGREGATE_PORTS) return null

    const wasEmpty = direction === 'input' && list.length === 0
    const type: MathType =
      init?.type && isAggregatePortMathType(init.type) ? init.type : direction === 'input' ? 'scalar' : 'color'
    const prefix = direction === 'input' ? 'in' : 'out'
    const key = uniqueAggregatePortKey(
      init?.key ?? `${prefix}${list.length + 1}`,
      prefix,
      list.map(p => p.key),
    )
    const label = init?.label?.trim() || (direction === 'input' ? `输入 ${list.length + 1}` : `输出 ${list.length + 1}`)
    const port: AggregatePortDef =
      direction === 'input'
        ? { key, label, type, defaultValue: defaultUniformValueForType(type) }
        : { key, label, type }

    remember()
    list.push(port)
    let boundUnboundInput = false
    if (direction === 'input') {
      if (wasEmpty) {
        for (const n of def.graph.nodes) {
          if (n.kind === AGGREGATE_INPUT_KIND && !n.params.portKey) {
            n.params = { portKey: key }
            applyLockedNodeSignature(n, type)
            boundUnboundInput = true
          }
        }
      }
      const targetKind = aggregateKindOf(aggId)
      const val = portDefaultToNodeParam(port)
      for (const item of allDocumentGraphs()) {
        for (const n of item.graph.nodes) {
          if (n.kind === targetKind) {
            n.params[key] = Array.isArray(val) ? [...val] : val
          }
        }
      }
    }
    if (boundUnboundInput) {
      pruneAllDocumentGraphs()
    } else {
      syncRuntimeRegistry()
    }
    return key
  }

  /** 更新聚合节点输入/输出端口的键、标签、类型、默认值或独立预览模拟源，并同步迁移内外全部连线与参数。 */
  function updateAggregatePort(
    aggId: string,
    direction: 'input' | 'output',
    oldKey: string,
    patch: {
      key?: string
      label?: string
      type?: MathType
      defaultValue?: MaterialUniformValue
      previewSource?: AggregatePreviewSource
      description?: string
    },
  ): void {
    const def = doc.value.aggregates?.find(a => a.id === aggId)
    if (!def) return
    const list = direction === 'input' ? def.inputs : def.outputs
    const port = list.find(p => p.key === oldKey)
    if (!port) return

    const otherKeys = list.filter(p => p.key !== oldKey).map(p => p.key)
    const nextKey =
      patch.key !== undefined
        ? uniqueAggregatePortKey(patch.key, direction === 'input' ? 'in' : 'out', otherKeys)
        : port.key
    const nextLabel = patch.label !== undefined ? patch.label.trim().slice(0, 48) || port.label : port.label
    const nextType: MathType =
      patch.type !== undefined && isAggregatePortMathType(patch.type) ? patch.type : port.type
    const typeChanged = nextType !== port.type
    const keyChanged = nextKey !== port.key

    const nextDefault =
      direction === 'input'
        ? patch.defaultValue !== undefined
          ? adaptAggregatePortDefault(patch.defaultValue, nextType)
          : typeChanged
            ? adaptAggregatePortDefault(port.defaultValue, nextType, port.type)
            : port.defaultValue
        : undefined
    const nextPreviewSource =
      direction === 'input'
        ? normalizePreviewSource(patch.previewSource ?? port.previewSource, nextType)
        : 'default'
    const nextDesc = patch.description !== undefined ? patch.description.trim().slice(0, 200) : port.description

    const defaultOnly =
      !keyChanged &&
      !typeChanged &&
      nextLabel === port.label &&
      nextDesc === port.description &&
      (nextPreviewSource === 'default' ? undefined : nextPreviewSource) === port.previewSource

    if (
      defaultOnly &&
      (direction !== 'input' ||
        (nextDefault !== undefined && sameParamValue(port.defaultValue as ParamValue | undefined, nextDefault)))
    ) {
      return
    }

    remember(defaultOnly ? `agg-port-def:${aggId}:${oldKey}` : '')
    port.key = nextKey
    port.label = nextLabel
    port.type = nextType
    if (nextDesc) port.description = nextDesc
    else delete port.description
    if (direction === 'input') {
      port.defaultValue = nextDefault
      if (nextPreviewSource !== 'default') port.previewSource = nextPreviewSource
      else delete port.previewSource
    }

    const targetKind = aggregateKindOf(aggId)
    if (keyChanged) {
      if (direction === 'input') {
        for (const n of def.graph.nodes) {
          if (n.kind === AGGREGATE_INPUT_KIND && n.params.portKey === oldKey) {
            n.params = { portKey: nextKey }
          }
        }
      } else {
        const aggOutNode = def.graph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND)
        for (const edge of def.graph.edges) {
          if (aggOutNode && edge.to === aggOutNode.id && edge.input === oldKey) {
            edge.input = nextKey
          }
        }
      }
      for (const item of allDocumentGraphs()) {
        const instanceIds = new Set(item.graph.nodes.filter(n => n.kind === targetKind).map(n => n.id))
        for (const n of item.graph.nodes) {
          if (n.kind === targetKind && direction === 'input' && oldKey in n.params) {
            n.params[nextKey] = n.params[oldKey]!
            delete n.params[oldKey]
          }
        }
        for (const edge of item.graph.edges) {
          if (direction === 'input' && instanceIds.has(edge.to) && edge.input === oldKey) {
            edge.input = nextKey
          }
          if (direction === 'output' && instanceIds.has(edge.from) && edge.output === oldKey) {
            edge.output = nextKey
          }
        }
      }
    }

    if (typeChanged && direction === 'input') {
      for (const n of def.graph.nodes) {
        if (n.kind === AGGREGATE_INPUT_KIND && n.params.portKey === nextKey) {
          applyLockedNodeSignature(n, nextType)
        }
      }
      const adaptedParam = portDefaultToNodeParam(port)
      for (const item of allDocumentGraphs()) {
        for (const n of item.graph.nodes) {
          if (n.kind === targetKind) {
            n.params[nextKey] = Array.isArray(adaptedParam) ? [...adaptedParam] : adaptedParam
          }
        }
      }
    }

    if (typeChanged || keyChanged) {
      pruneAllDocumentGraphs()
    } else {
      syncRuntimeRegistry()
    }
  }

  /** 删除聚合节点的指定输入或输出端口（输出端口至少保留 1 个），并级联清理关联连线与参数。 */
  function removeAggregatePort(aggId: string, direction: 'input' | 'output', key: string): boolean {
    const def = doc.value.aggregates?.find(a => a.id === aggId)
    if (!def) return false
    const list = direction === 'input' ? def.inputs : def.outputs
    if (direction === 'output' && list.length <= 1) return false
    const idx = list.findIndex(p => p.key === key)
    if (idx < 0) return false

    remember()
    list.splice(idx, 1)

    if (direction === 'input') {
      const fallbackPort = def.inputs[0]
      for (const n of def.graph.nodes) {
        if (n.kind === AGGREGATE_INPUT_KIND && n.params.portKey === key) {
          n.params = { portKey: fallbackPort ? fallbackPort.key : '' }
          applyLockedNodeSignature(n, fallbackPort ? fallbackPort.type : 'scalar')
        }
      }
    } else {
      const aggOutNode = def.graph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND)
      def.graph.edges = def.graph.edges.filter(edge => {
        if (aggOutNode && edge.to === aggOutNode.id && edge.input === key) return false
        return true
      })
    }

    const targetKind = aggregateKindOf(aggId)
    for (const item of allDocumentGraphs()) {
      const instanceIds = new Set(item.graph.nodes.filter(n => n.kind === targetKind).map(n => n.id))
      if (direction === 'input') {
        for (const n of item.graph.nodes) {
          if (n.kind === targetKind) delete n.params[key]
        }
      }
      item.graph.edges = item.graph.edges.filter(edge => {
        if (direction === 'input' && instanceIds.has(edge.to) && edge.input === key) return false
        if (direction === 'output' && instanceIds.has(edge.from) && edge.output === key) return false
        return true
      })
    }

    pruneAllDocumentGraphs()
    return true
  }

  /** 调整聚合节点端口排列顺序（所有连线按稳定端口键索引，排序零断线）。 */
  function moveAggregatePort(aggId: string, direction: 'input' | 'output', key: string, delta: -1 | 1): void {
    const def = doc.value.aggregates?.find(a => a.id === aggId)
    if (!def) return
    const list = direction === 'input' ? def.inputs : def.outputs
    const idx = list.findIndex(p => p.key === key)
    const nextIdx = idx + delta
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return
    remember()
    const [moved] = list.splice(idx, 1)
    list.splice(nextIdx, 0, moved!)
    syncRuntimeRegistry()
  }

  /** 将项目内指定聚合节点（连同其嵌套子聚合）保存到浏览器个人聚合库供跨项目复用。 */
  function saveAggregateToLibrary(
    aggId: string,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
    const def = docAggregates.value.find(a => a.id === aggId)
    if (!def) return { ok: false, reason: '找不到要保存的自定义节点' }
    const res = saveAggregateDefToLibrary(def, availableAggregates.value)
    if (!res.ok) return res
    syncRuntimeRegistry()
    return { ok: true }
  }

  /** 从浏览器个人聚合库移除指定条目（不影响当前项目内已拷贝使用的副本）。 */
  function deleteLibraryAggregate(aggId: string): void {
    removeAggregateDefFromLibrary(aggId)
    syncRuntimeRegistry()
  }

  /** 从外部 JSON 文件导入一个自定义聚合节点及其嵌套子聚合到当前项目并可选存入个人聚合库。 */
  function importAggregateBundle(
    root: AggregateNodeDef,
    bundle: readonly AggregateNodeDef[],
  ):
    | { readonly ok: true; readonly imported: AggregateNodeDef; readonly libraryWarning?: string }
    | { readonly ok: false; readonly reason: string } {
    const existingIds = new Set(docAggregates.value.map(a => a.id))
    const newCount = bundle.filter(item => !existingIds.has(item.id)).length
    if (docAggregates.value.length + newCount > MAX_AGGREGATES) {
      return {
        ok: false,
        reason: `导入后自定义节点总数将超过项目上限（${MAX_AGGREGATES} 个），请先清理旧节点`,
      }
    }

    remember()
    doc.value.aggregates ??= []
    const existingById = new Map(doc.value.aggregates.map((a, idx) => [a.id, idx]))
    for (const item of bundle) {
      const cloned = cloneAggregateDef(item)
      const hitIdx = existingById.get(cloned.id)
      if (hitIdx !== undefined) {
        doc.value.aggregates[hitIdx] = cloned
      } else {
        existingById.set(cloned.id, doc.value.aggregates.length)
        doc.value.aggregates.push(cloned)
      }
    }
    const libRes = saveAggregateDefToLibrary(root, bundle)
    pruneAllDocumentGraphs()
    const imported = doc.value.aggregates.find(a => a.id === root.id) ?? root
    return libRes.ok ? { ok: true, imported } : { ok: true, imported, libraryWarning: libRes.reason }
  }

  return {
    createAggregate,
    duplicateAggregate,
    updateAggregateMeta,
    deleteAggregate,
    bindNodeAggregateInput,
    addAggregatePort,
    updateAggregatePort,
    removeAggregatePort,
    moveAggregatePort,
    saveAggregateToLibrary,
    deleteLibraryAggregate,
    importAggregateBundle,
  }
}
