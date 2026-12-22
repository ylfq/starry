/**
 * 统一着色器与自定义聚合节点图编辑器状态与命令组合式函数。
 * - 支持在着色器主图与任意层级自定义聚合节点内部子图之间无缝钻取/返回（面包屑编辑栈）；
 * - 严格在聚合节点内拦截任何着色器输入/输出等外部依赖节点及循环嵌套；
 * - 统一管理材质级预定义 `Uniform` / `Attribute`、聚合节点 CRUD、端口接口同步迁移与个人聚合库复用。
 */

import { computed, ref, watch } from 'vue'
import {
  AGGREGATE_COLOR_PRESETS,
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  adaptAggregatePortDefault,
  adaptParamsForSignature,
  adaptUniformValueForType,
  aggregateIdFromKind,
  aggregateKindOf,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_NAMES,
  cloneAggregateDef,
  collectTransitiveAggregateIds,
  compatiblePortsFor,
  compatibleSignatures,
  createStarterAggregateDef,
  defaultParams,
  defaultThumbShapeFromIndex,
  defaultUniformValueForType,
  definitionOf,
  getAggregateRegistryVersion,
  indexResolvedGraph,
  isAggregateAnchorKind,
  isAggregateKind,
  isAggregateOutputKind,
  isAggregatePortMathType,
  isAllowedInAggregate,
  isAttributeMathType,
  isMaterialOutputKind,
  isMaterialShaderKind,
  isNoiseKind,
  isOutputKind,
  isPreviewEnabled,
  isSingletonEndpointKind,
  isUniformMathType,
  makeNode,
  nodeSignature,
  normalizePreviewSource,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveGraph,
  resolveThumbShapeFromIndex,
  resolveUniformDef,
  setActiveAggregateInterface,
  signatureOf,
  syncAggregateRegistry,
  tryConnectEdges,
  uniqueAggregatePortKey,
  uniqueMaterialDefName,
  uniformValueToLanes,
  withAggregateInterface,
  wouldAggregateCreateCycle,
  type AggregateNodeDef,
  type AggregatePortDef,
  type AggregatePreviewSource,
  type GNode,
  type Graph,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
  type ParamValue,
  type Params,
} from '../graph'
import { putAssetBlob, putAssetDataUrl, type TextureAssetRecord } from '../gpu'
import { isScalarType, type MathType } from '../math'
import {
  removeAggregateDefFromLibrary,
  saveAggregateDefToLibrary,
  savedAggregateLibrary,
} from './AggregateLibraryStore'
import type { DocumentMode, DocumentState } from './DocumentCodec'
import { useDocument } from './useDocument'

/** 尝试建立连线的结果：成功或附带面向用户的精确类型/环路诊断消息。 */
export type ConnectOutcome = { ok: true } | { ok: false; message: string }

/** 尝试添加节点的结果。 */
export type AddNodeOutcome = { ok: true } | { ok: false; reason: string }

/** 编辑面包屑单项。 */
export interface EditBreadcrumbItem {
  readonly id: string | null
  readonly label: string
  readonly depth: number
}

/** 载入新文档或切入子图时的默认初始选中节点策略。 */
function initialSelection(graph: Graph): string {
  return (
    graph.nodes.find(n => isMaterialShaderKind(n.kind))?.id ??
    graph.nodes.find(n => isAggregateKind(n.kind))?.id ??
    graph.nodes.find(n => isMaterialOutputKind(n.kind))?.id ??
    graph.nodes.find(n => isNoiseKind(n.kind))?.id ??
    graph.nodes.find(n => n.kind !== 'uv' && !isOutputKind(n.kind) && !isAggregateAnchorKind(n.kind))?.id ??
    graph.nodes[0]?.id ??
    ''
  )
}

function makeShortUid(prefix: string): string {
  const token = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
  return `${prefix}_${token}`
}

function applyLockedNodeSignature(node: GNode, targetType: MathType): void {
  const primaryId = definitionOf(node.kind).defaultSignature.id
  if (targetType === primaryId) delete node.signature
  else node.signature = targetType
  delete node.overloadParams
}

function portDefaultToNodeParam(port: AggregatePortDef): ParamValue {
  const lanes = uniformValueToLanes(port.defaultValue, port.type)
  if (port.type === 'bool') return lanes[0] ? 1 : 0
  if (isScalarType(port.type)) return lanes[0] ?? 0
  return lanes
}

/** 与 `DocumentValidator` 严格对齐的编辑期容量上限（防止编辑超限后刷新触发文档校验拒绝）。 */
const MAX_GRAPH_NODES = 256
const MAX_GRAPH_EDGES = 1024
const MAX_MATERIAL_UNIFORMS = 64
const MAX_MATERIAL_ATTRIBUTES = 64
const MAX_DOCUMENT_AGGREGATES = 64
const MAX_DOCUMENT_ASSETS = 32

/** 封装节点图编辑、着色器/聚合节点双模式切换、选择、连接、参数修改与自定义聚合接口管理的核心状态管理器。 */
export function useGraphEditor() {
  const { doc, saveStatus, consumeStartupNotice, canUndo, canRedo, remember, endTransaction, undo, redo } = useDocument()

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
  const materialUniforms = computed<readonly MaterialUniformDef[]>(() => doc.value.uniforms ?? [])
  const materialAttributes = computed<readonly MaterialAttributeDef[]>(() => doc.value.attributes ?? [])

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

  const resolved = computed(() => {
    void registryTick.value
    syncAggregateRegistry(availableAggregates.value)
    setActiveAggregateInterface(activeAggregate.value)
    return resolveGraph(graph.value) ?? graph.value
  })

  const initialId = initialSelection(graph.value)
  const selected = ref(initialId)
  const selectedIds = ref<Set<string>>(new Set(initialId ? [initialId] : []))
  const current = computed(() => resolved.value.nodes.find(n => n.id === selected.value))
  const drivenInputs = computed(
    () => new Set(graph.value.edges.filter(e => e.to === selected.value).map(e => e.input)),
  )
  const compatibleNodeSignatures = computed(() => {
    void registryTick.value
    return selected.value ? new Set(compatibleSignatures(graph.value, selected.value)) : new Set<string>()
  })
  const outputNodeCount = computed(() => graph.value.nodes.filter(n => isOutputKind(n.kind)).length)

  // 撤销、重做或切换子图可能改变节点集合；同步清理失效选择
  watch(
    graph,
    currentGraph => {
      const validIds = new Set(currentGraph.nodes.map(n => n.id))
      if ([...selectedIds.value].some(id => !validIds.has(id))) {
        selectedIds.value = new Set([...selectedIds.value].filter(id => validIds.has(id)))
      }
      if (!selected.value || validIds.has(selected.value)) return
      const fallback = initialSelection(currentGraph)
      selected.value = fallback
      if (fallback && selectedIds.value.size === 0) selectedIds.value = new Set([fallback])
    },
    { flush: 'sync' },
  )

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

  /** 单选指定节点。 */
  function select(id: string): void {
    selected.value = id
    selectedIds.value = id ? new Set([id]) : new Set()
    endTransaction()
  }

  /** 多选一组节点并可选指定主焦点节点。 */
  function selectMany(ids: readonly string[], primary?: string): void {
    const valid = new Set(graph.value.nodes.map(n => n.id))
    const next = new Set(ids.filter(id => valid.has(id)))
    selectedIds.value = next
    selected.value = primary && next.has(primary) ? primary : ([...next].at(-1) ?? '')
    endTransaction()
  }

  /** 替换整份文档（载入案例、新建模板或导入 JSON 时调用，支持撤销回退）。 */
  function replaceDocument(next: DocumentState, selection?: string): void {
    remember()
    doc.value = next
    if (next.mode === 'aggregate' && next.rootAggregateId) {
      editStack.value = [next.rootAggregateId]
    } else {
      editStack.value = []
    }
    syncRuntimeRegistry()
    const targetGraph =
      next.mode === 'aggregate' && next.rootAggregateId
        ? (next.aggregates?.find(a => a.id === next.rootAggregateId)?.graph ?? next.graph)
        : next.graph
    const nextSel = selection ?? initialSelection(targetGraph)
    selected.value = nextSel
    selectedIds.value = nextSel ? new Set([nextSel]) : new Set()
  }

  /** 重命名当前文档（独立聚合节点模式下同步更新根聚合节点名称）。 */
  function renameDocument(name: string): void {
    if (name === doc.value.name) return
    remember()
    doc.value.name = name
    if (doc.value.mode === 'aggregate' && doc.value.rootAggregateId) {
      const root = doc.value.aggregates?.find(a => a.id === doc.value.rootAggregateId)
      if (root) root.name = name
    }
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
    const nextSel = initialSelection(target.graph)
    selected.value = nextSel
    selectedIds.value = nextSel ? new Set([nextSel]) : new Set()
    endTransaction()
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
    const nextSel = initialSelection(graph.value)
    selected.value = nextSel
    selectedIds.value = nextSel ? new Set([nextSel]) : new Set()
    endTransaction()
  }

  /**
   * 添加节点（严格按当前模式执行边界校验）：
   * - 着色器模式禁止添加 `aggregateInput` / `aggregateOutput`；
   * - 聚合节点模式仅允许白名单内的纯运算节点、专属输入/输出锚点与无循环嵌套的其他聚合节点。
   */
  function addNode(
    kind: Kind,
    center: Pick<GNode, 'x' | 'y'>,
    exact = false,
    signature?: string,
    initialRefId?: string,
  ): AddNodeOutcome {
    if (activeMode.value === 'shader' && isAggregateAnchorKind(kind)) {
      return { ok: false, reason: '「自定义输入 / 自定义输出」仅能在自定义节点内部使用' }
    }

    if (activeMode.value === 'aggregate') {
      const curAggId = activeAggregateId.value ?? undefined
      if (isAggregateKind(kind)) {
        const childId = aggregateIdFromKind(kind)
        if (curAggId && wouldAggregateCreateCycle(curAggId, childId, availableAggregates.value)) {
          return { ok: false, reason: '无法嵌套添加该自定义节点：会形成循环引用' }
        }
      } else if (!isAllowedInAggregate(kind, curAggId, availableAggregates.value)) {
        return { ok: false, reason: '自定义节点内仅允许纯运算节点，不支持绑定着色器外部依赖的节点' }
      }
    }

    const nodes = graph.value.nodes
    if (nodes.length >= MAX_GRAPH_NODES) {
      return { ok: false, reason: `当前画布节点数量已达上限（${MAX_GRAPH_NODES} 个）` }
    }
    if (isSingletonEndpointKind(kind)) {
      const existing = nodes.find(n => n.kind === kind)
      if (existing) {
        select(existing.id)
        const label =
          kind === AGGREGATE_OUTPUT_KIND
            ? '当前自定义节点已有自定义输出节点'
            : kind === 'vertexOutput'
              ? '当前节点图已有顶点输出'
              : kind === 'mrtOutput'
                ? '当前节点图已有 MRT 材质输出'
                : '当前节点图已有常规材质输出'
        return { ok: false, reason: label }
      }
    }

    let x = exact ? Math.round(center.x) : Math.round(center.x - 85)
    let y = exact ? Math.round(center.y) : Math.round(center.y - 55)
    if (!exact) {
      while (nodes.some(n => Math.abs(n.x - x) < 40 && Math.abs(n.y - y) < 40)) {
        x += 30
        y += 34
      }
    }

    if (isAggregateKind(kind)) {
      const targetAggId = aggregateIdFromKind(kind)
      const neededIds = collectTransitiveAggregateIds([targetAggId], availableAggregates.value)
      const existingDocIds = new Set(docAggregates.value.map(a => a.id))
      const missingCount = neededIds.filter(id => !existingDocIds.has(id)).length
      const hasTarget = availableAggregates.value.some(a => a.id === targetAggId)
      if (!hasTarget) return { ok: false, reason: '找不到对应的自定义节点定义' }
      if (docAggregates.value.length + missingCount > MAX_DOCUMENT_AGGREGATES) {
        return { ok: false, reason: `项目内自定义节点定义数量已达上限（${MAX_DOCUMENT_AGGREGATES} 个）` }
      }
    }

    remember()
    if (isAggregateKind(kind)) {
      const ensured = ensureAggregateInDoc(aggregateIdFromKind(kind))
      if (!ensured) return { ok: false, reason: '找不到对应的自定义节点定义' }
    }

    const node = makeNode(kind, x, y, signature)
    if (kind === 'uniform') {
      const targetDef =
        (initialRefId ? resolveUniformDef(initialRefId, materialUniforms.value) : undefined) ??
        materialUniforms.value[0] ??
        BUILTIN_MATERIAL_UNIFORMS[0]
      node.params = { refId: targetDef ? targetDef.id : '' }
      applyLockedNodeSignature(node, targetDef ? targetDef.type : 'scalar')
    } else if (kind === 'attribute') {
      const targetDef =
        (initialRefId ? resolveAttributeDef(initialRefId, materialAttributes.value) : undefined) ??
        materialAttributes.value[0] ??
        BUILTIN_MATERIAL_ATTRIBUTES[0]
      node.params = { refId: targetDef ? targetDef.id : '' }
      applyLockedNodeSignature(node, targetDef ? targetDef.type : 'color')
    } else if (kind === AGGREGATE_INPUT_KIND) {
      const inputs = activeAggregate.value?.inputs ?? []
      const targetPort = (initialRefId ? inputs.find(p => p.key === initialRefId) : undefined) ?? inputs[0]
      node.params = { portKey: targetPort ? targetPort.key : '' }
      applyLockedNodeSignature(node, targetPort ? targetPort.type : 'scalar')
    }
    nodes.push(node)
    selected.value = node.id
    selectedIds.value = new Set([node.id])
    return { ok: true }
  }

  /** 成组更新多个节点的世界坐标（同一拖拽事务合并历史快照）。 */
  function moveMany(updates: readonly { id: string; x: number; y: number }[]): void {
    const changes: { node: GNode; x: number; y: number }[] = []
    for (const item of updates) {
      const node = graph.value.nodes.find(n => n.id === item.id)
      if (node && (node.x !== item.x || node.y !== item.y)) {
        changes.push({ node, x: item.x, y: item.y })
      }
    }
    if (changes.length === 0) return
    const key = changes
      .map(c => c.node.id)
      .sort()
      .join(',')
    remember('move:' + key)
    for (const { node, x, y } of changes) {
      node.x = x
      node.y = y
    }
  }

  /** 移动单个节点的世界坐标。 */
  function move(id: string, x: number, y: number): void {
    moveMany([{ id, x, y }])
  }

  /** 删除当前选中节点：着色器模式保护最后一个材质输出，自定义节点模式保护专属自定义输出节点。 */
  function removeNode(): { removed: number; keptOutput: boolean; keptAggregateAnchor: boolean } {
    const targets = selectedIds.value.size > 0 ? selectedIds.value : new Set(selected.value ? [selected.value] : [])
    if (targets.size === 0) return { removed: 0, keptOutput: false, keptAggregateAnchor: false }

    const totalOutputs = graph.value.nodes.filter(n => isOutputKind(n.kind)).length
    let outputsDeleted = 0
    const removable = new Set<string>()
    let keptOutput = false
    let keptAggregateAnchor = false

    for (const node of graph.value.nodes) {
      if (!targets.has(node.id)) continue
      if (isAggregateOutputKind(node.kind)) {
        keptAggregateAnchor = true
      } else if (isOutputKind(node.kind)) {
        if (totalOutputs - outputsDeleted <= 1) {
          keptOutput = true
        } else {
          outputsDeleted++
          removable.add(node.id)
        }
      } else {
        removable.add(node.id)
      }
    }

    if (removable.size === 0) return { removed: 0, keptOutput, keptAggregateAnchor }
    remember()
    const remainingNodes = graph.value.nodes.filter(n => !removable.has(n.id))
    const remainingEdges = graph.value.edges.filter(e => !removable.has(e.from) && !removable.has(e.to))
    graph.value.nodes = remainingNodes
    graph.value.edges = pruneInvalidEdges({ nodes: remainingNodes, edges: remainingEdges })
    pruneUnusedAssets()
    const next = remainingNodes[0]?.id ?? ''
    selected.value = next
    selectedIds.value = next ? new Set([next]) : new Set()
    return { removed: removable.size, keptOutput, keptAggregateAnchor }
  }

  /** 先验证替换后的整张图，再一次性提交新连线；失败时返回精确的结构化类型错误说明。 */
  function connect(from: string, to: string, input: string, output?: string): ConnectOutcome {
    const edges = graph.value.edges
    if (edges.some(e => e.from === from && e.output === output && e.to === to && e.input === input)) {
      return { ok: true }
    }
    const result = tryConnectEdges(graph.value, from, to, input, output)
    if (!result.ok) return { ok: false, message: result.diagnostic.message }
    if (result.edges.length > MAX_GRAPH_EDGES) {
      return { ok: false, message: `当前画布连线数量已达上限（${MAX_GRAPH_EDGES} 条）` }
    }
    remember()
    graph.value.edges = result.edges
    return { ok: true }
  }

  /** 断开目标输入端口的连线，并级联修剪因上游类型回退而失效的下游连线。 */
  function disconnect(to: string, input: string): void {
    const remaining = graph.value.edges.filter(e => e.to !== to || e.input !== input)
    if (remaining.length === graph.value.edges.length) return
    remember()
    graph.value.edges = pruneInvalidEdges({ nodes: graph.value.nodes, edges: remaining })
  }

  /** 查询与指定起线端口类型兼容的所有异性端口键集合。 */
  function compatiblePorts(pending: { id: string; input?: string | undefined; output?: string | undefined }): Set<string> {
    return compatiblePortsFor(graph.value, pending, resolved.value)
  }

  /** 切换单个节点卡片上方的实时缩略图显示状态。 */
  function togglePreview(id: string): void {
    const node = graph.value.nodes.find(n => n.id === id)
    if (!node) return
    remember()
    node.preview = !isPreviewEnabled(node)
  }

  /** 手动切换节点卡片缩略图的平面 / 球面几何映射模式。 */
  function togglePreviewShape(id: string): void {
    const node = graph.value.nodes.find(n => n.id === id)
    if (!node) return
    const idx = indexResolvedGraph(resolved.value)
    const currentShape = resolveThumbShapeFromIndex(idx, id)
    const nextShape = currentShape === 'sphere' ? 'plane' : 'sphere'
    const autoShape = defaultThumbShapeFromIndex(idx, id)
    remember()
    if (nextShape === autoShape) {
      delete node.previewShape
    } else {
      node.previewShape = nextShape
    }
  }

  function editableParams(node: GNode, active: GNode): Params {
    const baseSig = nodeSignature(node).id
    const activeSig = nodeSignature(active).id
    if (baseSig === activeSig) return node.params
    node.overloadParams ??= {}
    node.overloadParams[activeSig] ??= {}
    return node.overloadParams[activeSig]
  }

  function sameParamValue(a: ParamValue | undefined, b: ParamValue): boolean {
    if (Object.is(a, b)) return true
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  }

  /** 清理文档 `assets` 字典中不再被任何着色器 `imageTexture` 节点引用的孤立图片。 */
  function pruneUnusedAssets(): void {
    const assets = doc.value.assets
    if (!assets) return
    const referenced = new Set<string>()
    for (const n of doc.value.graph.nodes) {
      for (const v of Object.values(n.params)) {
        if (typeof v === 'string' && v.startsWith('asset:')) referenced.add(v)
      }
      if (n.overloadParams) {
        for (const sub of Object.values(n.overloadParams)) {
          for (const v of Object.values(sub ?? {})) {
            if (typeof v === 'string' && v.startsWith('asset:')) referenced.add(v)
          }
        }
      }
    }
    for (const key of Object.keys(assets)) {
      if (!referenced.has(key)) delete assets[key]
    }
    if (Object.keys(assets).length === 0) delete doc.value.assets
  }

  // ── 材质级 Uniform / Attribute 管理 ──────────────────────────────────────────

  function bindNodeMaterialDef(nodeId: string, refId: string): void {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    if (!node || (node.kind !== 'uniform' && node.kind !== 'attribute')) return

    if (node.kind === 'uniform') {
      const def = resolveUniformDef(refId, materialUniforms.value)
      const nextRef = def ? def.id : ''
      const nextType: MathType = def ? def.type : 'scalar'
      if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
      remember()
      node.params = { refId: nextRef }
      applyLockedNodeSignature(node, nextType)
      graph.value.edges = pruneInvalidEdges(graph.value)
      return
    }

    const def = resolveAttributeDef(refId, materialAttributes.value)
    const nextRef = def ? def.id : ''
    const nextType: MathType = def ? def.type : 'color'
    if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
    remember()
    node.params = { refId: nextRef }
    applyLockedNodeSignature(node, nextType)
    graph.value.edges = pruneInvalidEdges(graph.value)
  }

  function addMaterialUniform(init?: { name?: string; type?: MathType; value?: MaterialUniformValue }): string {
    if (materialUniforms.value.length >= MAX_MATERIAL_UNIFORMS) return ''
    const type: MathType = init?.type && isUniformMathType(init.type) ? init.type : 'scalar'
    const name = uniqueMaterialDefName(init?.name ?? 'uParam', 'uParam', [
      ...BUILTIN_UNIFORM_NAMES,
      ...materialUniforms.value.map(u => u.name),
    ])
    const value =
      init?.value !== undefined ? adaptUniformValueForType(init.value, type) : defaultUniformValueForType(type)
    const id = makeShortUid('u')
    const wasEmpty = materialUniforms.value.length === 0

    remember()
    doc.value.uniforms ??= []
    doc.value.uniforms.push({ id, name, type, value })

    if (wasEmpty) {
      let boundAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    return id
  }

  function updateMaterialUniform(
    id: string,
    patch: { name?: string; type?: MathType; value?: MaterialUniformValue },
  ): void {
    const list = doc.value.uniforms
    const def = list?.find(u => u.id === id)
    if (!list || !def) return

    const otherNames = [...BUILTIN_UNIFORM_NAMES, ...list.filter(u => u.id !== id).map(u => u.name)]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'uParam', otherNames) : def.name
    const nextType: MathType = patch.type !== undefined && isUniformMathType(patch.type) ? patch.type : def.type
    const typeChanged = nextType !== def.type
    const nextValue: MaterialUniformValue =
      patch.value !== undefined
        ? adaptUniformValueForType(patch.value, nextType)
        : typeChanged
          ? adaptUniformValueForType(def.value, nextType, def.type)
          : def.value

    if (nextName === def.name && !typeChanged && sameParamValue(def.value, nextValue)) return

    const valueOnly = nextName === def.name && !typeChanged
    remember(valueOnly ? `mat-u-val:${id}` : '')
    def.name = nextName
    def.type = nextType
    def.value = nextValue

    if (typeChanged) {
      let affectedAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
  }

  function removeMaterialUniform(id: string): void {
    const list = doc.value.uniforms
    if (!list) return
    const idx = list.findIndex(u => u.id === id)
    if (idx < 0) return

    remember()
    list.splice(idx, 1)
    if (list.length === 0) delete doc.value.uniforms

    let affectedAny = false
    const fallbackUniform = list[0] ?? BUILTIN_MATERIAL_UNIFORMS[0]
    for (const n of doc.value.graph.nodes) {
      if (n.kind === 'uniform' && n.params.refId === id) {
        n.params = { refId: fallbackUniform ? fallbackUniform.id : '' }
        applyLockedNodeSignature(n, fallbackUniform ? fallbackUniform.type : 'scalar')
        affectedAny = true
      }
    }
    if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
  }

  function addMaterialAttribute(init?: { name?: string; type?: MathType }): string {
    if (materialAttributes.value.length >= MAX_MATERIAL_ATTRIBUTES) return ''
    const type: MathType = init?.type && isAttributeMathType(init.type) ? init.type : 'color'
    const name = uniqueMaterialDefName(init?.name ?? 'aCustom', 'aCustom', [
      ...BUILTIN_ATTRIBUTE_NAMES,
      ...materialAttributes.value.map(a => a.name),
    ])
    const id = makeShortUid('a')
    const wasEmpty = materialAttributes.value.length === 0

    remember()
    doc.value.attributes ??= []
    doc.value.attributes.push({ id, name, type })

    if (wasEmpty) {
      let boundAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'attribute' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    return id
  }

  function updateMaterialAttribute(id: string, patch: { name?: string; type?: MathType }): void {
    const list = doc.value.attributes
    const def = list?.find(a => a.id === id)
    if (!list || !def) return

    const otherNames = [...BUILTIN_ATTRIBUTE_NAMES, ...list.filter(a => a.id !== id).map(a => a.name)]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'aCustom', otherNames) : def.name
    const nextType: MathType = patch.type !== undefined && isAttributeMathType(patch.type) ? patch.type : def.type
    const typeChanged = nextType !== def.type

    if (nextName === def.name && !typeChanged) return

    remember()
    def.name = nextName
    def.type = nextType

    if (typeChanged) {
      let affectedAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'attribute' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
  }

  function removeMaterialAttribute(id: string): void {
    const list = doc.value.attributes
    if (!list) return
    const idx = list.findIndex(a => a.id === id)
    if (idx < 0) return

    remember()
    list.splice(idx, 1)
    if (list.length === 0) delete doc.value.attributes

    let affectedAny = false
    const fallbackAttr = list[0] ?? BUILTIN_MATERIAL_ATTRIBUTES[0]
    for (const n of doc.value.graph.nodes) {
      if (n.kind === 'attribute' && n.params.refId === id) {
        n.params = { refId: fallbackAttr ? fallbackAttr.id : '' }
        applyLockedNodeSignature(n, fallbackAttr ? fallbackAttr.type : 'color')
        affectedAny = true
      }
    }
    if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
  }

  // ── 自定义聚合节点 CRUD 与端口接口管理 ────────────────────────────────────────

  /** 新建自定义纯运算聚合节点并可选立即进入其内部画布编辑（达项目上限时返回 `null`）。 */
  function createAggregate(init?: { name?: string; empty?: boolean; enter?: boolean }): AggregateNodeDef | null {
    if (docAggregates.value.length >= MAX_DOCUMENT_AGGREGATES) return null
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
    if (docAggregates.value.length >= MAX_DOCUMENT_AGGREGATES) return null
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
    if (list.length >= 16) return null

    const wasEmpty = direction === 'input' && list.length === 0
    const type: MathType = init?.type && isAggregatePortMathType(init.type) ? init.type : direction === 'input' ? 'scalar' : 'color'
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
      // 同步迁移内部「自定义输入」选择器的 portKey 绑定及「自定义输出」锚点连线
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
      // 同步迁移所有外部实例节点连线与参数键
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
  ): { readonly ok: true; readonly imported: AggregateNodeDef; readonly libraryWarning?: string } | { readonly ok: false; readonly reason: string } {
    const existingIds = new Set(docAggregates.value.map(a => a.id))
    const newCount = bundle.filter(item => !existingIds.has(item.id)).length
    if (docAggregates.value.length + newCount > MAX_DOCUMENT_AGGREGATES) {
      return {
        ok: false,
        reason: `导入后自定义节点总数将超过项目上限（${MAX_DOCUMENT_AGGREGATES} 个），请先清理旧节点`,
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

  /** 修改未连线驱动的节点参数值（按节点与参数键合并连续编辑事务）。 */
  function editNodeParam(id: string, key: string, value: ParamValue): void {
    const node = graph.value.nodes.find(n => n.id === id)
    const active = resolved.value.nodes.find(n => n.id === id)
    if (!node || !active) return
    if ((node.kind === 'uniform' || node.kind === 'attribute') && key === 'refId') {
      bindNodeMaterialDef(id, typeof value === 'string' ? value : '')
      return
    }
    if (node.kind === AGGREGATE_INPUT_KIND && key === 'portKey') {
      bindNodeAggregateInput(id, typeof value === 'string' ? value : '')
      return
    }
    if (sameParamValue(active.params[key], value)) return
    if (graph.value.edges.some(e => e.to === id && e.input === key)) return
    remember(id + ':' + key)
    editableParams(node, active)[key] = value
    if (key === 'asset') pruneUnusedAssets()
  }

  /** 注册用户上传的位图贴图（校验目标节点与 32 张上限后再写入 IndexedDB 与撤销栈）。 */
  function uploadNodeAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): string {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    const active = resolved.value.nodes.find(n => n.id === nodeId)
    if (!node || !active) return ''

    const currentAssetCount = Object.keys(doc.value.assets ?? {}).length
    const prevAssetId = typeof active.params[paramKey] === 'string' ? active.params[paramKey] : ''
    const willReclaimPrev =
      prevAssetId.startsWith('asset:') &&
      !doc.value.graph.nodes.some(
        n => n.id !== nodeId && Object.values(n.params).some(v => v === prevAssetId),
      )
    if (currentAssetCount - (willReclaimPrev ? 1 : 0) >= MAX_DOCUMENT_ASSETS) {
      return ''
    }

    const suffix = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    const assetId = `asset:${suffix}`
    if (record.blob) {
      void putAssetBlob(assetId, record.blob)
    } else if (record.dataUrl) {
      void putAssetDataUrl(assetId, record.dataUrl)
    }
    remember()
    doc.value.assets ??= {}
    doc.value.assets[assetId] = {
      name: record.name,
      ...(record.width !== undefined ? { width: record.width } : {}),
      ...(record.height !== undefined ? { height: record.height } : {}),
    }
    editableParams(node, active)[paramKey] = assetId
    pruneUnusedAssets()
    return assetId
  }

  /** 将当前选中节点的所有参数恢复为当前签名的默认值。 */
  function resetParams(): void {
    const node = graph.value.nodes.find(n => n.id === selected.value)
    const active = current.value
    if (!node || !active) return
    if (node.kind === 'uniform' || node.kind === 'attribute' || node.kind === AGGREGATE_INPUT_KIND) return
    const defaults = defaultParams(active.kind, active.signature)
    if (Object.entries(defaults).every(([key, value]) => sameParamValue(active.params[key], value))) return
    remember()
    Object.assign(editableParams(node, active), defaults)
    pruneUnusedAssets()
  }

  /** 显式切换节点的目标签名，并保留旧签名的参数快照以便切回时恢复。 */
  function setNodeSignature(id: string, signatureId: string): void {
    const node = graph.value.nodes.find(n => n.id === id)
    const active = resolved.value.nodes.find(n => n.id === id)
    if (!node || !active) return
    const def = definitionOf(node.kind)
    if (!def.library?.component && !def.signatureSelectable) return
    const target = signatureOf(node.kind, signatureId)
    if (nodeSignature(active).id === target.id && nodeSignature(node).id === target.id) return
    if (!compatibleSignatures(graph.value, id).includes(target.id)) return
    remember()
    const prevSig = nodeSignature(node)
    if (prevSig.id !== target.id) {
      node.overloadParams ??= {}
      node.overloadParams[prevSig.id] = { ...node.params }
      const nextParams = adaptParamsForSignature(node, target)
      node.params = { ...nextParams, ...node.overloadParams[target.id] }
      delete node.overloadParams[target.id]
      if (Object.keys(node.overloadParams).length === 0) delete node.overloadParams
    }
    const primaryId = definitionOf(node.kind).defaultSignature.id
    if (target.id === primaryId) delete node.signature
    else node.signature = target.id
  }

  return {
    doc,
    docMode,
    activeMode,
    activeAggregateId,
    activeAggregate,
    docAggregates,
    libraryAggregates,
    availableAggregates,
    editBreadcrumbs,
    registryTick,
    graph,
    materialUniforms,
    materialAttributes,
    resolved,
    selected,
    selectedIds,
    current,
    drivenInputs,
    compatibleNodeSignatures,
    outputNodeCount,
    saveStatus,
    consumeStartupNotice,
    canUndo,
    canRedo,
    undo,
    redo,
    endTransaction,
    replaceDocument,
    renameDocument,
    enterAggregate,
    exitAggregate,
    select,
    selectMany,
    addNode,
    move,
    moveMany,
    removeNode,
    connect,
    disconnect,
    compatiblePorts,
    togglePreview,
    togglePreviewShape,
    bindNodeMaterialDef,
    bindNodeAggregateInput,
    addMaterialUniform,
    updateMaterialUniform,
    removeMaterialUniform,
    addMaterialAttribute,
    updateMaterialAttribute,
    removeMaterialAttribute,
    createAggregate,
    duplicateAggregate,
    updateAggregateMeta,
    deleteAggregate,
    addAggregatePort,
    updateAggregatePort,
    removeAggregatePort,
    moveAggregatePort,
    saveAggregateToLibrary,
    deleteLibraryAggregate,
    importAggregateBundle,
    editNodeParam,
    uploadNodeAsset,
    setNodeSignature,
    resetParams,
  }
}
