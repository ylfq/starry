/**
 * 节点图编辑器状态与命令组合式函数。
 * 画布和预览读取经类型求解器推断后的 `resolved` 图；所有写操作按节点 ID 写回原始文档，
 * 保留多态节点在各签名下的独立参数覆盖表，并确保每次增删连线后整图始终类型合法。
 */

import { computed, ref, watch } from 'vue'
import {
  adaptParamsForSignature,
  compatiblePortsFor,
  compatibleSignatures,
  defaultParams,
  definitionOf,
  isPreviewEnabled,
  makeNode,
  nodeSignature,
  pruneInvalidEdges,
  resolveGraph,
  signatureOf,
  tryConnectEdges,
  type GNode,
  type Graph,
  type Kind,
  type ParamValue,
  type Params,
} from '../graph'
import type { DocumentState } from './DocumentCodec'
import { useDocument } from './useDocument'

/** 尝试建立连线的结果：成功或附带面向用户的精确类型/环路诊断消息。 */
export type ConnectOutcome = { ok: true } | { ok: false; message: string }

/** 载入新文档时的默认初始选中节点策略（优先选中噪声节点或非起止的中间计算节点）。 */
function initialSelection(graph: Graph): string {
  return (
    graph.nodes.find(n => definitionOf(n.kind).group === '噪声')?.id ??
    graph.nodes.find(n => n.kind !== 'uv' && n.kind !== 'output')?.id ??
    graph.nodes[0]?.id ??
    ''
  )
}

/** 封装节点图编辑、选择、连接、参数修改与签名切换的核心状态管理器。 */
export function useGraphEditor() {
  const { doc, saveStatus, canUndo, canRedo, remember, endTransaction, undo, redo } = useDocument()
  const graph = computed(() => doc.value.graph)
  const resolved = computed(() => resolveGraph(graph.value) ?? graph.value)
  const initialId = initialSelection(graph.value)
  const selected = ref(initialId)
  const selectedIds = ref<Set<string>>(new Set(initialId ? [initialId] : []))
  const current = computed(() => resolved.value.nodes.find(n => n.id === selected.value))
  const drivenInputs = computed(
    () => new Set(graph.value.edges.filter(e => e.to === selected.value).map(e => e.input)),
  )
  const compatibleNodeSignatures = computed(() =>
    selected.value ? new Set(compatibleSignatures(graph.value, selected.value)) : new Set<string>(),
  )

  // 撤销或重做可能移除选中节点；同步清理失效选择，仅在主焦点失效时回退
  watch(
    doc,
    ({ graph: currentGraph }) => {
      const validIds = new Set(currentGraph.nodes.map(n => n.id))
      if ([...selectedIds.value].some(id => !validIds.has(id))) {
        selectedIds.value = new Set([...selectedIds.value].filter(id => validIds.has(id)))
      }
      if (!selected.value || validIds.has(selected.value)) return
      const fallback =
        [...selectedIds.value].at(-1) ??
        currentGraph.nodes.find(n => n.kind !== 'uv' && n.kind !== 'output')?.id ??
        currentGraph.nodes[0]?.id ??
        ''
      selected.value = fallback
      if (fallback && selectedIds.value.size === 0) selectedIds.value = new Set([fallback])
    },
    { flush: 'sync' },
  )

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

  /** 替换整份文档（载入案例或导入 JSON 时调用，支持撤销回退）。 */
  function replaceDocument(next: DocumentState, selection = initialSelection(next.graph)): void {
    remember()
    doc.value = next
    selected.value = selection
    selectedIds.value = selection ? new Set([selection]) : new Set()
  }

  /** 重命名当前文档。 */
  function renameDocument(name: string): void {
    if (name === doc.value.name) return
    remember()
    doc.value.name = name
  }

  /** 添加节点；每张图只允许一个纹理输出节点，重复添加时定位已有输出节点并返回 `false`。 */
  function addNode(kind: Kind, center: Pick<GNode, 'x' | 'y'>, exact = false, signature?: string): boolean {
    const nodes = graph.value.nodes
    if (kind === 'output') {
      const existing = nodes.find(n => n.kind === 'output')
      if (existing) {
        select(existing.id)
        return false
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
    remember()
    const node = makeNode(kind, x, y, signature)
    nodes.push(node)
    selected.value = node.id
    selectedIds.value = new Set([node.id])
    return true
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

  /** 删除当前选中的非输出节点，并级联清理不再合法的下游连线。 */
  function removeNode(): { removed: number; keptOutput: boolean } {
    const targets = selectedIds.value.size > 0 ? selectedIds.value : new Set(selected.value ? [selected.value] : [])
    if (targets.size === 0) return { removed: 0, keptOutput: false }
    const removable = new Set<string>()
    let keptOutput = false
    for (const node of graph.value.nodes) {
      if (!targets.has(node.id)) continue
      if (node.kind === 'output') keptOutput = true
      else removable.add(node.id)
    }
    if (removable.size === 0) return { removed: 0, keptOutput }
    remember()
    const remainingNodes = graph.value.nodes.filter(n => !removable.has(n.id))
    const remainingEdges = graph.value.edges.filter(e => !removable.has(e.from) && !removable.has(e.to))
    graph.value.nodes = remainingNodes
    graph.value.edges = pruneInvalidEdges({ nodes: remainingNodes, edges: remainingEdges })
    const next = remainingNodes[0]?.id ?? ''
    selected.value = next
    selectedIds.value = next ? new Set([next]) : new Set()
    return { removed: removable.size, keptOutput }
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

  /** 获取当前推断签名对应的可写参数对象（非默认签名写入 `overloadParams` 覆盖表）。 */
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

  /** 修改未连线驱动的节点参数值（按节点与参数键合并连续编辑事务）。 */
  function editNodeParam(id: string, key: string, value: ParamValue): void {
    const node = graph.value.nodes.find(n => n.id === id)
    const active = resolved.value.nodes.find(n => n.id === id)
    if (!node || !active || sameParamValue(active.params[key], value)) return
    if (graph.value.edges.some(e => e.to === id && e.input === key)) return
    remember(id + ':' + key)
    editableParams(node, active)[key] = value
  }

  /** 将当前选中节点的所有参数恢复为当前签名的默认值。 */
  function resetParams(): void {
    const node = graph.value.nodes.find(n => n.id === selected.value)
    const active = current.value
    if (!node || !active) return
    const defaults = defaultParams(active.kind, active.signature)
    if (Object.entries(defaults).every(([key, value]) => sameParamValue(active.params[key], value))) return
    remember()
    Object.assign(editableParams(node, active), defaults)
  }

  /** 显式切换节点的目标签名，并保留旧签名的参数快照以便切回时恢复。 */
  function setNodeSignature(id: string, signatureId: string): void {
    const node = graph.value.nodes.find(n => n.id === id)
    const active = resolved.value.nodes.find(n => n.id === id)
    if (!node || !active) return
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
    graph,
    resolved,
    selected,
    selectedIds,
    current,
    drivenInputs,
    compatibleNodeSignatures,
    saveStatus,
    canUndo,
    canRedo,
    undo,
    redo,
    endTransaction,
    replaceDocument,
    renameDocument,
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
    editNodeParam,
    setNodeSignature,
    resetParams,
  }
}
