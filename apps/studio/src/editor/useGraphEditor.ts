/**
 * 节点图编辑器状态与命令组合式函数。
 * 画布和预览读取经类型求解器推断后的 `resolved` 图；所有写操作按节点 ID 写回原始文档，
 * 保留多态节点在各签名下的独立参数覆盖表，并统一管理材质级预定义 `Uniform` / `Attribute` 及节点自动类型推断。
 */

import { computed, ref, watch } from 'vue'
import {
  adaptParamsForSignature,
  adaptUniformValueForType,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_NAMES,
  compatiblePortsFor,
  compatibleSignatures,
  defaultParams,
  defaultThumbShapeFromIndex,
  defaultUniformValueForType,
  definitionOf,
  indexResolvedGraph,
  isAttributeMathType,
  isMaterialOutputKind,
  isMaterialShaderKind,
  isOutputKind,
  isPreviewEnabled,
  isSingletonEndpointKind,
  isUniformMathType,
  makeNode,
  nodeSignature,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveGraph,
  resolveThumbShapeFromIndex,
  resolveUniformDef,
  signatureOf,
  tryConnectEdges,
  uniqueMaterialDefName,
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
import type { MathType } from '../math'
import type { DocumentState } from './DocumentCodec'
import { useDocument } from './useDocument'

/** 尝试建立连线的结果：成功或附带面向用户的精确类型/环路诊断消息。 */
export type ConnectOutcome = { ok: true } | { ok: false; message: string }

/** 载入新文档时的默认初始选中节点策略（优先选中材质着色节点、MRT 输出、噪声节点或中间计算节点）。 */
function initialSelection(graph: Graph): string {
  return (
    graph.nodes.find(n => isMaterialShaderKind(n.kind))?.id ??
    graph.nodes.find(n => isMaterialOutputKind(n.kind))?.id ??
    graph.nodes.find(n => definitionOf(n.kind).group === '噪声')?.id ??
    graph.nodes.find(n => n.kind !== 'uv' && !isOutputKind(n.kind))?.id ??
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

/** 封装节点图编辑、选择、连接、参数修改、材质级 Uniform/Attribute 配置、贴图资产上传与签名切换的核心状态管理器。 */
export function useGraphEditor() {
  const { doc, saveStatus, canUndo, canRedo, remember, endTransaction, undo, redo } = useDocument()
  const graph = computed(() => doc.value.graph)
  const materialUniforms = computed<readonly MaterialUniformDef[]>(() => doc.value.uniforms ?? [])
  const materialAttributes = computed<readonly MaterialAttributeDef[]>(() => doc.value.attributes ?? [])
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
  const outputNodeCount = computed(() => graph.value.nodes.filter(n => isOutputKind(n.kind)).length)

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
        currentGraph.nodes.find(n => n.kind !== 'uv' && !isOutputKind(n.kind))?.id ??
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

  /** 替换整份文档（载入案例、新建模板或导入 JSON 时调用，支持撤销回退）。 */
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

  /**
   * 添加节点；各片元终点与独立顶点输出节点各自唯一，重复添加同类终点时选中已有节点并返回 `false`。
   * 对于 `uniform` 与 `attribute` 节点，若已传入 `initialRefId` 或材质配置中已存在定义，自动预选并按所选定义自动推断输出类型。
   */
  function addNode(
    kind: Kind,
    center: Pick<GNode, 'x' | 'y'>,
    exact = false,
    signature?: string,
    initialRefId?: string,
  ): boolean {
    const nodes = graph.value.nodes
    if (isSingletonEndpointKind(kind)) {
      const existing = nodes.find(n => n.kind === kind)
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
    }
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

  /** 删除当前选中节点，并确保整张图至少保留一个终点输出节点（`output`、`materialOutput` 或 `mrtOutput`）。 */
  function removeNode(): { removed: number; keptOutput: boolean } {
    const targets = selectedIds.value.size > 0 ? selectedIds.value : new Set(selected.value ? [selected.value] : [])
    if (targets.size === 0) return { removed: 0, keptOutput: false }

    const totalOutputs = graph.value.nodes.filter(n => isOutputKind(n.kind)).length
    let outputsDeleted = 0
    const removable = new Set<string>()
    let keptOutput = false

    for (const node of graph.value.nodes) {
      if (!targets.has(node.id)) continue
      if (isOutputKind(node.kind)) {
        // 当存在两个独立终点时允许删除其中一个；只剩最后一个终点时予以保留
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

    if (removable.size === 0) return { removed: 0, keptOutput }
    remember()
    const remainingNodes = graph.value.nodes.filter(n => !removable.has(n.id))
    const remainingEdges = graph.value.edges.filter(e => !removable.has(e.from) && !removable.has(e.to))
    graph.value.nodes = remainingNodes
    graph.value.edges = pruneInvalidEdges({ nodes: remainingNodes, edges: remainingEdges })
    pruneUnusedAssets()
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

  /** 手动切换节点卡片缩略图的平面 / 球面几何映射模式（切回默认语义时自动移除覆写字段）。 */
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

  /** 清理文档 `assets` 字典中不再被任何 `imageTexture` 节点引用的孤立图片，控制本地存储体积。 */
  function pruneUnusedAssets(): void {
    const assets = doc.value.assets
    if (!assets) return
    const referenced = new Set<string>()
    for (const n of graph.value.nodes) {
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

  /**
   * 为 `Uniform` 或 `Attribute` 节点选择绑定的材质级预定义条目，
   * 自动推断并锁定该节点的输出类型，向全部下游多态节点传播类型，并修剪不兼容的定型连线。
   */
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

  /** 在当前材质上新建一条自定义 `Uniform`（若画布中存在未绑定的 `Uniform` 节点则自动绑定）。 */
  function addMaterialUniform(init?: {
    name?: string
    type?: MathType
    value?: MaterialUniformValue
  }): string {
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
      for (const n of graph.value.nodes) {
        if (n.kind === 'uniform' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) {
        graph.value.edges = pruneInvalidEdges(graph.value)
      }
    }
    return id
  }

  /** 更新材质级预定义 `Uniform` 的 `name`、`type` 或默认 `value`（修改 `type` 时自动更新所有引用节点的推断类型）。 */
  function updateMaterialUniform(
    id: string,
    patch: { name?: string; type?: MathType; value?: MaterialUniformValue },
  ): void {
    const list = doc.value.uniforms
    const def = list?.find(u => u.id === id)
    if (!list || !def) return

    const otherNames = [
      ...BUILTIN_UNIFORM_NAMES,
      ...list.filter(u => u.id !== id).map(u => u.name),
    ]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'uParam', otherNames) : def.name
    const nextType: MathType =
      patch.type !== undefined && isUniformMathType(patch.type) ? patch.type : def.type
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
      for (const n of graph.value.nodes) {
        if (n.kind === 'uniform' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) {
        graph.value.edges = pruneInvalidEdges(graph.value)
      }
    }
  }

  /** 删除一条材质级预定义 `Uniform`，并将引用该定义的 `Uniform` 节点重置为未选择状态。 */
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
    for (const n of graph.value.nodes) {
      if (n.kind === 'uniform' && n.params.refId === id) {
        n.params = { refId: fallbackUniform ? fallbackUniform.id : '' }
        applyLockedNodeSignature(n, fallbackUniform ? fallbackUniform.type : 'scalar')
        affectedAny = true
      }
    }
    if (affectedAny) {
      graph.value.edges = pruneInvalidEdges(graph.value)
    }
  }

  /** 在当前材质上新建一条预定义顶点属性 `Attribute`（若此前无定义，自动为未绑定的 `Attribute` 节点绑定并推断类型）。 */
  function addMaterialAttribute(init?: { name?: string; type?: MathType }): string {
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
      for (const n of graph.value.nodes) {
        if (n.kind === 'attribute' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) {
        graph.value.edges = pruneInvalidEdges(graph.value)
      }
    }
    return id
  }

  /** 更新材质级预定义 `Attribute` 的 `name` 或 `type`（修改 `type` 时自动更新所有引用节点的推断类型）。 */
  function updateMaterialAttribute(id: string, patch: { name?: string; type?: MathType }): void {
    const list = doc.value.attributes
    const def = list?.find(a => a.id === id)
    if (!list || !def) return

    const otherNames = [
      ...BUILTIN_ATTRIBUTE_NAMES,
      ...list.filter(a => a.id !== id).map(a => a.name),
    ]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'aCustom', otherNames) : def.name
    const nextType: MathType =
      patch.type !== undefined && isAttributeMathType(patch.type) ? patch.type : def.type
    const typeChanged = nextType !== def.type

    if (nextName === def.name && !typeChanged) return

    remember()
    def.name = nextName
    def.type = nextType

    if (typeChanged) {
      let affectedAny = false
      for (const n of graph.value.nodes) {
        if (n.kind === 'attribute' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) {
        graph.value.edges = pruneInvalidEdges(graph.value)
      }
    }
  }

  /** 删除一条材质级预定义 `Attribute`，并将引用该定义的 `Attribute` 节点重置为未选择状态。 */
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
    for (const n of graph.value.nodes) {
      if (n.kind === 'attribute' && n.params.refId === id) {
        n.params = { refId: fallbackAttr ? fallbackAttr.id : '' }
        applyLockedNodeSignature(n, fallbackAttr ? fallbackAttr.type : 'color')
        affectedAny = true
      }
    }
    if (affectedAny) {
      graph.value.edges = pruneInvalidEdges(graph.value)
    }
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
    if (sameParamValue(active.params[key], value)) return
    if (graph.value.edges.some(e => e.to === id && e.input === key)) return
    remember(id + ':' + key)
    editableParams(node, active)[key] = value
    if (key === 'asset') pruneUnusedAssets()
  }

  /** 注册用户上传的位图贴图：二进制载荷沉降入 IndexedDB `AssetBlobStore`，文档与历史快照仅记录轻量元数据。 */
  function uploadNodeAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): string {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    const active = resolved.value.nodes.find(n => n.id === nodeId)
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
    if (node && active) {
      editableParams(node, active)[paramKey] = assetId
    }
    pruneUnusedAssets()
    return assetId
  }

  /** 将当前选中节点的所有参数恢复为当前签名的默认值（`Uniform` / `Attribute` 节点保持当前选择，不重置为未选择）。 */
  function resetParams(): void {
    const node = graph.value.nodes.find(n => n.id === selected.value)
    const active = current.value
    if (!node || !active) return
    if (node.kind === 'uniform' || node.kind === 'attribute') return
    const defaults = defaultParams(active.kind, active.signature)
    if (Object.entries(defaults).every(([key, value]) => sameParamValue(active.params[key], value))) return
    remember()
    Object.assign(editableParams(node, active), defaults)
    pruneUnusedAssets()
  }

  /** 显式切换节点的目标签名，并保留旧签名的参数快照以便切回时恢复（禁止对 `signatureSelectable: false` 节点手动切换）。 */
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
    togglePreviewShape,
    bindNodeMaterialDef,
    addMaterialUniform,
    updateMaterialUniform,
    removeMaterialUniform,
    addMaterialAttribute,
    updateMaterialAttribute,
    removeMaterialAttribute,
    editNodeParam,
    uploadNodeAsset,
    setNodeSignature,
    resetParams,
  }
}
