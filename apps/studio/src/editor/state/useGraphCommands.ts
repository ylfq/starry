/**
 * 节点图编辑命令切片：选择、增删移动节点、连线/断线、参数与重载签名编辑、贴图上传以及文档替换/重命名。
 */

import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  adaptParamsForSignature,
  aggregateIdFromKind,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  collectTransitiveAggregateIds,
  compatiblePortsFor,
  compatibleSignatures,
  defaultParams,
  defaultThumbShapeFromIndex,
  definitionOf,
  indexResolvedGraph,
  isAggregateAnchorKind,
  isAggregateKind,
  isAggregateOutputKind,
  isAllowedInAggregate,
  isOutputAnchorKind,
  isOutputKind,
  isPreviewEnabled,
  makeNode,
  nodeSignature,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveGraph,
  resolveThumbShapeFromIndex,
  resolveUniformDef,
  signatureOf,
  tryConnectEdges,
  wouldAggregateCreateCycle,
  type AggregateNodeDef,
  type Edge,
  type GNode,
  type Graph,
  type Kind,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type ParamValue,
  type Params,
} from '../../graph'
import { putAssetBlob, putAssetDataUrl } from '../../gpu/assets/AssetBlobStore'
import type { TextureAssetRecord } from '../../gpu/types'
import type { DocumentMode, DocumentState } from '../document/DocumentCodec'
import { MAX_AGGREGATES, MAX_DOCUMENT_ASSETS } from '../document/DocumentLimits'
import {
  applyLockedNodeSignature,
  collectReferencedAssetIds,
  initialSelection,
  pruneUnusedAssetsInDoc,
  sameParamValue,
  type AddNodeOutcome,
  type ConnectOutcome,
} from './helpers'

/** 节点图核心编辑命令切片所需的响应式状态与跨切片协作回调。 */
export interface GraphCommandsDeps {
  readonly doc: Ref<DocumentState>
  readonly graph: ComputedRef<Graph>
  readonly activeMode: ComputedRef<DocumentMode>
  readonly activeAggregateId: ComputedRef<string | null>
  readonly activeAggregate: ComputedRef<AggregateNodeDef | null>
  readonly docAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly availableAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly editStack: Ref<string[]>
  readonly registryTick: Ref<number>
  readonly materialUniforms: ComputedRef<readonly MaterialUniformDef[]>
  readonly materialAttributes: ComputedRef<readonly MaterialAttributeDef[]>
  readonly remember: (key?: string) => void
  readonly endTransaction: () => void
  readonly syncRuntimeRegistry: () => void
  readonly ensureAggregateInDoc: (aggId: string) => AggregateNodeDef | null
  readonly bindNodeMaterialDef: (nodeId: string, refId: string) => void
  readonly bindNodeAggregateInput: (nodeId: string, portKey: string) => void
}

/** 封装节点图拓扑编辑、选择态维护、类型求解投影、参数与贴图修改。 */
export function useGraphCommands({
  doc,
  graph,
  activeMode,
  activeAggregateId,
  activeAggregate,
  docAggregates,
  availableAggregates,
  editStack,
  registryTick,
  materialUniforms,
  materialAttributes,
  remember,
  endTransaction,
  syncRuntimeRegistry,
  ensureAggregateInDoc,
  bindNodeMaterialDef,
  bindNodeAggregateInput,
}: GraphCommandsDeps) {
  /** 纯计算属性：运行时聚合注册表由 `useAggregateNavigation` 的同步监听器实时维护。 */
  const resolved = computed(() => {
    void registryTick.value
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

  function resetSelectionForGraph(targetGraph: Graph, explicitSelection?: string): void {
    const nextSel = explicitSelection ?? initialSelection(targetGraph)
    selected.value = nextSel
    selectedIds.value = nextSel ? new Set([nextSel]) : new Set()
    endTransaction()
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
    editStack.value = next.mode === 'aggregate' && next.rootAggregateId ? [next.rootAggregateId] : []
    syncRuntimeRegistry()
    const targetGraph =
      next.mode === 'aggregate' && next.rootAggregateId
        ? (next.aggregates?.find(a => a.id === next.rootAggregateId)?.graph ?? next.graph)
        : next.graph
    resetSelectionForGraph(targetGraph, selection)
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
    if (isOutputAnchorKind(kind)) {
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
      if (docAggregates.value.length + missingCount > MAX_AGGREGATES) {
        return { ok: false, reason: `项目内自定义节点定义数量已达上限（${MAX_AGGREGATES} 个）` }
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
    return { ok: true, nodeId: node.id }
  }

  /** 原子替换当前活动画布的节点与连线（供批量声明式构图单步可撤销提交使用）。 */
  function replaceActiveGraph(
    next: Graph,
    selection?: string,
    requiredAggregateIds?: readonly string[],
  ): void {
    remember()
    if (requiredAggregateIds) {
      for (const aggId of requiredAggregateIds) {
        ensureAggregateInDoc(aggId)
      }
    }
    graph.value.nodes = next.nodes
    graph.value.edges = next.edges
    pruneUnusedAssetsInDoc(doc.value)
    resetSelectionForGraph(graph.value, selection)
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

  /** 删除当前选中节点：中继点默认执行「溶解」重连上下游以保留数据流；传 `hardDelete: true`（Shift+Delete）则彻底删除。 */
  function removeNode(options?: { hardDelete?: boolean }): {
    removed: number
    dissolvedReroutes: number
    keptOutput: boolean
    keptAggregateAnchor: boolean
  } {
    const targets = selectedIds.value.size > 0 ? selectedIds.value : new Set(selected.value ? [selected.value] : [])
    if (targets.size === 0) {
      return { removed: 0, dissolvedReroutes: 0, keptOutput: false, keptAggregateAnchor: false }
    }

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

    if (removable.size === 0) {
      return { removed: 0, dissolvedReroutes: 0, keptOutput, keptAggregateAnchor }
    }

    const dissolveIds = new Set<string>()
    if (!options?.hardDelete) {
      for (const node of graph.value.nodes) {
        if (removable.has(node.id) && node.kind === 'reroute') {
          dissolveIds.add(node.id)
        }
      }
    }

    remember()
    const currentEdges = graph.value.edges
    const remainingNodes = graph.value.nodes.filter(n => !removable.has(n.id))
    let nextEdges = currentEdges.filter(e => !removable.has(e.from) && !removable.has(e.to))

    // 溶解中继点：把每个待溶解中继点的上游来源直接重连到所有保留的下游输入端口
    if (dissolveIds.size > 0) {
      const incomingByReroute = new Map<string, Edge>()
      for (const e of currentEdges) {
        if (dissolveIds.has(e.to) && e.input === 'in') {
          incomingByReroute.set(e.to, e)
        }
      }
      const resolveUpstream = (
        startRerouteId: string,
      ): { from: string; output?: string | undefined } | null => {
        let curId = startRerouteId
        const visited = new Set<string>()
        while (dissolveIds.has(curId)) {
          if (visited.has(curId)) return null
          visited.add(curId)
          const inEdge = incomingByReroute.get(curId)
          if (!inEdge) return null
          if (!dissolveIds.has(inEdge.from)) {
            if (removable.has(inEdge.from)) return null
            return { from: inEdge.from, output: inEdge.output }
          }
          curId = inEdge.from
        }
        return null
      }

      const reconnected: Edge[] = []
      for (const e of currentEdges) {
        if (!dissolveIds.has(e.from) || removable.has(e.to)) continue
        const upstream = resolveUpstream(e.from)
        if (!upstream) continue
        if (upstream.from === e.to) continue
        const already = nextEdges.some(ex => ex.to === e.to && ex.input === e.input)
        if (!already) {
          reconnected.push({
            from: upstream.from,
            ...(upstream.output !== undefined ? { output: upstream.output } : {}),
            to: e.to,
            input: e.input,
          })
        }
      }
      if (reconnected.length > 0) {
        nextEdges = [...nextEdges, ...reconnected]
      }
    }

    graph.value.nodes = remainingNodes
    graph.value.edges = pruneInvalidEdges({ nodes: remainingNodes, edges: nextEdges })
    pruneUnusedAssetsInDoc(doc.value)
    const next = remainingNodes[0]?.id ?? ''
    selected.value = next
    selectedIds.value = next ? new Set([next]) : new Set()
    return {
      removed: removable.size,
      dissolvedReroutes: dissolveIds.size,
      keptOutput,
      keptAggregateAnchor,
    }
  }

  /** 在指定连线上点击位置插入一个中继点（将 `A -> B` 拆成 `A -> R -> B`，记为单条撤销记录）。 */
  function insertRerouteOnEdge(edge: Edge, worldPoint: { x: number; y: number }): string | null {
    const idx = graph.value.edges.findIndex(
      e => e.from === edge.from && e.output === edge.output && e.to === edge.to && e.input === edge.input,
    )
    if (idx < 0) return null
    remember()
    const reroute = makeNode('reroute', Math.round(worldPoint.x - 7), Math.round(worldPoint.y - 7))
    graph.value.nodes.push(reroute)
    const nextEdges = [...graph.value.edges]
    nextEdges.splice(
      idx,
      1,
      {
        from: edge.from,
        ...(edge.output !== undefined ? { output: edge.output } : {}),
        to: reroute.id,
        input: 'in',
      },
      {
        from: reroute.id,
        to: edge.to,
        input: edge.input,
      },
    )
    graph.value.edges = nextEdges
    selected.value = reroute.id
    selectedIds.value = new Set([reroute.id])
    return reroute.id
  }

  /** 先验证替换后的整张图，再一次性提交新连线；失败时返回精确的结构化类型错误说明。 */
  function connect(from: string, to: string, input: string, output?: string): ConnectOutcome {
    const edges = graph.value.edges
    if (edges.some(e => e.from === from && e.output === output && e.to === to && e.input === input)) {
      return { ok: true }
    }
    const result = tryConnectEdges(graph.value, from, to, input, output)
    if (!result.ok) return { ok: false, message: result.diagnostic.message }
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

  /** 显式设置单个节点卡片上方的实时缩略图显示状态。 */
  function setNodePreview(id: string, enabled: boolean): void {
    const node = graph.value.nodes.find(n => n.id === id)
    if (!node || isPreviewEnabled(node) === enabled) return
    remember()
    node.preview = enabled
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
    if (key === 'asset') pruneUnusedAssetsInDoc(doc.value)
  }

  /** 注册用户上传的位图贴图（校验目标节点与上限后再写入 IndexedDB 与撤销栈；同步计入 `overloadParams` 引用）。 */
  function uploadNodeAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): string {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    const active = resolved.value.nodes.find(n => n.id === nodeId)
    if (!node || !active) return ''

    const currentAssetCount = Object.keys(doc.value.assets ?? {}).length
    const prevAssetId = typeof active.params[paramKey] === 'string' ? active.params[paramKey] : ''
    const remainingRefs = collectReferencedAssetIds(doc.value.graph.nodes, {
      nodeId,
      activeParamKey: paramKey,
      activeSigId: nodeSignature(active).id,
    })
    const willReclaimPrev = prevAssetId.startsWith('asset:') && !remainingRefs.has(prevAssetId)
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
    pruneUnusedAssetsInDoc(doc.value)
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
    pruneUnusedAssetsInDoc(doc.value)
  }

  /** 显式切换节点的目标签名，并保留旧签名的参数快照以便切回时恢复。 */
  function setNodeSignature(id: string, signatureId: string): void {
    const node = graph.value.nodes.find(n => n.id === id)
    const active = resolved.value.nodes.find(n => n.id === id)
    if (!node || !active) return
    const def = definitionOf(node.kind)
    if (!def.signatureSelectable) return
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
    resolved,
    selected,
    selectedIds,
    current,
    drivenInputs,
    compatibleNodeSignatures,
    outputNodeCount,
    resetSelectionForGraph,
    select,
    selectMany,
    replaceDocument,
    replaceActiveGraph,
    renameDocument,
    addNode,
    move,
    moveMany,
    removeNode,
    insertRerouteOnEdge,
    connect,
    disconnect,
    compatiblePorts,
    togglePreview,
    setNodePreview,
    togglePreviewShape,
    editNodeParam,
    uploadNodeAsset,
    setNodeSignature,
    resetParams,
  }
}
