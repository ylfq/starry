<script setup lang="ts">
/**
 * 繁星（Starry）应用根外壳组件。
 * 统一编排「着色器编辑」与「自定义聚合节点（纯运算子图）」两套无缝衔接的工作流，
 * 协调共享 WebGPU 渲染服务、全局动画时钟、可折叠三栏工作台、快捷键绑定及文档/导出弹窗。
 */

import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  AGGREGATE_INPUT_KIND,
  aggregateKindOf,
  createStarterAggregateDef,
  defaultMaterialGraph,
  defaultMrtMaterialGraph,
  definitionOf,
  isAnimatedBuiltinUniformId,
  isMaterialOutputKind,
  nodeLabel,
  resolveAttributeDef,
  resolveUniformDef,
  type Kind,
  type OutputKind,
} from './graph'
import {
  downloadTslModuleFile,
  gpuServiceKey,
  type BakeChannel,
  type PreviewChannel,
  type PreviewMode,
  type TextureAssetRecord,
} from './gpu'
import { showcaseCases, showcaseDocument, showcaseInfo, type ShowcaseId } from './showcase'
import {
  parseAggregateImportDetailed,
  serializeAggregateDocument,
  type DocumentState,
} from './editor/DocumentCodec'
import { resolveNodeDrivenStates } from './editor/DrivenValues'
import {
  ADAPTIVE_RESOLUTION_VALUE,
  isFixedPreviewResolution,
  isPreviewResolutionSetting,
  type FixedPreviewResolution,
  type PreviewResolutionSetting,
} from './editor/PreviewShapes'
import { useGraphEditor } from './editor/useGraphEditor'
import { usePlayback } from './editor/usePlayback'
import { useStudioShortcuts } from './editor/useStudioShortcuts'
import { useStudioView } from './editor/useStudioView'
import AggregatePanel from './components/AggregatePanel.vue'
import GpuRecoveryOverlay from './components/GpuRecoveryOverlay.vue'
import GraphCanvas from './components/GraphCanvas.vue'
import Icon from './components/Icon.vue'
import MaterialDefsPanel from './components/MaterialDefsPanel.vue'
import MaterialPreviewPanel from './components/MaterialPreviewPanel.vue'
import NodeInspector from './components/NodeInspector.vue'
import NodeLibrary from './components/NodeLibrary.vue'
import ShowcaseGallery from './components/ShowcaseGallery.vue'
import StudioDialogs from './components/StudioDialogs.vue'
import StudioTopbar, { type MobileTab } from './components/StudioTopbar.vue'
import WorkspaceHeader from './components/WorkspaceHeader.vue'

const injectedGpu = inject(gpuServiceKey)
if (!injectedGpu) throw new Error('缺少 GPUService 上下文')
const gpu = injectedGpu

const viewport = ref<InstanceType<typeof GraphCanvas>>()
const library = ref<InstanceType<typeof NodeLibrary>>()
const dialogs = ref<InstanceType<typeof StudioDialogs>>()

const {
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
} = useGraphEditor()

const hasMrtOutput = computed(
  () => activeMode.value === 'shader' && graph.value.nodes.some(n => n.kind === 'mrtOutput'),
)
const hasVertexOutput = computed(
  () => activeMode.value === 'shader' && graph.value.nodes.some(n => n.kind === 'vertexOutput'),
)
const presentOutputs = computed<readonly OutputKind[]>(() => {
  if (activeMode.value !== 'shader') return []
  const order: OutputKind[] = ['materialOutput', 'mrtOutput']
  return order.filter(k => graph.value.nodes.some(n => n.kind === k))
})
const materialColorConnected = computed(() => {
  const activeKind = gpu.activeOutputKind.value
  if (!isMaterialOutputKind(activeKind)) return true
  const outNode = resolved.value.nodes.find(n => n.kind === activeKind)
  if (!outNode) return false
  return resolved.value.edges.some(e => e.to === outNode.id && e.input === 'color')
})

const canExitAggregate = computed(() => {
  if (activeMode.value !== 'aggregate') return false
  return editBreadcrumbs.value.length > 1
})

const pipelineShortBadge = computed(() => {
  if (activeMode.value === 'aggregate') return '自定义节点'
  const kind = gpu.activeOutputKind.value
  if (kind === 'mrtOutput') return '3D MRT'
  return '3D PBR'
})

const ENV_INTENSITY_STORAGE_KEY = 'starry.preview.envIntensity.v1'
const PREVIEW_RESOLUTION_STORAGE_KEY = 'starry.preview.resolution.v1'
const EXPORT_RESOLUTION_STORAGE_KEY = 'starry.export.resolution.v1'

function loadInitialEnvIntensity(): number {
  try {
    const raw = localStorage.getItem(ENV_INTENSITY_STORAGE_KEY)
    if (raw !== null) {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 10) return parsed
    }
  } catch {
    /* 禁用本地存储时回退默认强度 1 */
  }
  return 1
}

function loadInitialPreviewResolution(): PreviewResolutionSetting {
  try {
    const raw = localStorage.getItem(PREVIEW_RESOLUTION_STORAGE_KEY)
    if (raw === ADAPTIVE_RESOLUTION_VALUE) return ADAPTIVE_RESOLUTION_VALUE
    if (raw !== null) {
      const parsed = Number(raw)
      if (isPreviewResolutionSetting(parsed)) return parsed
    }
  } catch {
    /* 禁用本地存储时默认启用自适应分辨率 */
  }
  return ADAPTIVE_RESOLUTION_VALUE
}

function loadInitialExportResolution(): FixedPreviewResolution {
  try {
    const raw = localStorage.getItem(EXPORT_RESOLUTION_STORAGE_KEY)
    if (raw !== null) {
      const parsed = Number(raw)
      if (isFixedPreviewResolution(parsed)) return parsed
    }
  } catch {
    /* 禁用本地存储时回退默认烘焙尺寸 1024 */
  }
  return 1024
}

const mode = ref<PreviewMode>(activeMode.value === 'aggregate' ? 'plane' : 'sphere')
const lastShaderPreviewMode = ref<PreviewMode>('sphere')
const previewChannel = ref<PreviewChannel>('target0')
const aggregateOutputPort = ref('')
const envIntensity = ref<number>(loadInitialEnvIntensity())
const previewResolution = ref<PreviewResolutionSetting>(loadInitialPreviewResolution())
const exportResolution = ref<FixedPreviewResolution>(loadInitialExportResolution())
const expanded = ref(false)
const leftCollapsed = ref(false)
const rightCollapsed = ref(false)
const inspectorTab = ref<'node' | 'material' | 'aggregate'>('node')
const mobile = ref<MobileTab>('graph')
const toast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined

const { view, switchView } = useStudioView({
  onSwitchView: () => {
    expanded.value = false
  },
  onReturnToStudio: () => {
    viewport.value?.fit()
  },
})

const hasTimeNode = computed(() => {
  if (activeMode.value === 'aggregate') {
    const inputs = activeAggregate.value?.inputs
    if (!inputs || inputs.length === 0) return false
    return graph.value.nodes.some(
      n =>
        n.kind === AGGREGATE_INPUT_KIND &&
        inputs.find(p => p.key === String(n.params.portKey ?? ''))?.previewSource === 'time',
    )
  }
  return graph.value.nodes.some(
    n =>
      Boolean(definitionOf(n.kind).animated) ||
      (n.kind === 'uniform' && isAnimatedBuiltinUniformId(String(n.params.refId ?? ''))),
  )
})
const studioTimeActive = computed(() => view.value === 'studio' && hasTimeNode.value)
const { seconds, playing, play, seek, restart } = usePlayback(studioTimeActive)

// 同步自定义聚合节点上下文（必须在 setGraph 之前，确保 GPU 编译读取到最新的聚合子图与活动接口）
watch(
  [availableAggregates, activeAggregateId, registryTick],
  ([aggs, activeId]) => {
    gpu.setAggregates(aggs, activeId)
  },
  { immediate: true, deep: true },
)

watch(
  () => activeAggregate.value?.outputs,
  outputs => {
    if (!outputs || outputs.length === 0) {
      aggregateOutputPort.value = ''
      gpu.setAggregateOutputPort('')
      return
    }
    if (!outputs.some(p => p.key === aggregateOutputPort.value)) {
      aggregateOutputPort.value = outputs[0]!.key
    }
    gpu.setAggregateOutputPort(aggregateOutputPort.value)
  },
  { immediate: true, deep: true },
)

watch(aggregateOutputPort, key => {
  gpu.setAggregateOutputPort(key)
})

// 将贴图资产、材质级预定义 Uniform/Attribute、已求解节点图、参数变动、选中态、检视通道与动画时间同步到全局 WebGPU 调度器
watch(
  () => doc.value.assets,
  next => gpu.setAssets(next),
  { immediate: true, deep: true },
)
watch(
  [() => doc.value.uniforms, () => doc.value.attributes],
  ([u, a]) => gpu.setMaterialDefs(u, a),
  { immediate: true, deep: true },
)
watch(resolved, next => gpu.setGraph(next), { immediate: true })

// 仅在原地编辑参数（未触发整图对象重建）时执行增量参数同步
let lastParamsGraph = resolved.value
watch(
  () => resolved.value.nodes.map(node => [node.params, node.previewShape]),
  () => {
    if (resolved.value !== lastParamsGraph) {
      lastParamsGraph = resolved.value
      return
    }
    gpu.syncParams(resolved.value)
  },
  { deep: true },
)
watch(selected, id => gpu.setSelected(id), { immediate: true })
watch(previewChannel, ch => gpu.setPreviewChannel(ch), { immediate: true })
watch(
  envIntensity,
  val => {
    gpu.setEnvIntensity(val)
    try {
      localStorage.setItem(ENV_INTENSITY_STORAGE_KEY, String(val))
    } catch {
      /* 忽略无痕/受限存储异常 */
    }
  },
  { immediate: true },
)
watch(previewResolution, val => {
  try {
    localStorage.setItem(PREVIEW_RESOLUTION_STORAGE_KEY, String(val))
  } catch {
    /* 忽略无痕/受限存储异常 */
  }
})
watch(exportResolution, val => {
  try {
    localStorage.setItem(EXPORT_RESOLUTION_STORAGE_KEY, String(val))
  } catch {
    /* 忽略无痕/受限存储异常 */
  }
})
watch(seconds, t => gpu.setSeconds(t), { immediate: true })

// 在着色器模式与聚合节点模式切换时，保持预览几何体模式与右侧检查器页签一致合理
watch(activeMode, (nextMode, prevMode) => {
  if (nextMode === 'aggregate') {
    if (prevMode === 'shader') lastShaderPreviewMode.value = mode.value
    if (inspectorTab.value === 'material') inspectorTab.value = 'aggregate'
    mode.value = 'plane'
  } else {
    mode.value = lastShaderPreviewMode.value || 'sphere'
  }
})

watch(
  () => gpu.activeOutputKind.value,
  nextKind => {
    if (isMaterialOutputKind(nextKind) && mode.value === 'plane' && activeMode.value === 'shader') {
      mode.value = 'sphere'
    } else if (nextKind === 'aggregateOutput' && mode.value !== 'plane' && mode.value !== 'sphere') {
      mode.value = 'plane'
    }
  },
)

const gpuStatus = computed(() => gpu.ctx.status.value)
const compilingCount = computed(() => gpu.compilingNodes.value.size)
const statusLabel = computed(() => {
  switch (gpuStatus.value) {
    case 'initializing':
      return '渲染器初始化中'
    case 'ready':
      return '渲染器就绪'
    case 'lost':
    case 'recovering':
      return '显卡已重置，正在恢复'
    case 'failed':
      return '图形设备不可用'
  }
})
const showRecoveryOverlay = computed(
  () => gpuStatus.value === 'lost' || gpuStatus.value === 'recovering' || gpuStatus.value === 'failed',
)

/** 计算右侧属性栏中当前选中节点的所有连线驱动参数实时状态。 */
const drivenStates = computed(() =>
  resolveNodeDrivenStates(
    resolved.value,
    current.value,
    gpu.readoutKernel.portValues.value,
    gpu.spatialNodes.value,
  ),
)

const currentIsSpatial = computed(() =>
  current.value ? gpu.spatialNodes.value.has(current.value.id) : false,
)

function notify(message: string): void {
  toast.value = message
  clearTimeout(toastTimer)
  const duration = message.length > 28 ? 5200 : 2600
  toastTimer = setTimeout(() => {
    toast.value = ''
  }, duration)
}

function add(kind: Kind, signature?: string): void {
  const outcome = addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, signature)
  mobile.value = 'graph'
  if (outcome.ok) inspectorTab.value = 'node'
  notify(outcome.ok ? '已添加' + nodeLabel({ kind, signature }) : outcome.reason)
}

function addAt(kind: Kind, x: number, y: number, signature?: string): void {
  const outcome = addNode(kind, { x, y }, true, signature)
  mobile.value = 'graph'
  if (outcome.ok) {
    inspectorTab.value = 'node'
    library.value?.recordRecent(kind)
  }
  notify(outcome.ok ? '已添加' + nodeLabel({ kind, signature }) : outcome.reason)
}

function spawnMaterialDefNode(kind: 'uniform' | 'attribute', refId: string): void {
  const def =
    kind === 'uniform'
      ? resolveUniformDef(refId, materialUniforms.value)
      : resolveAttributeDef(refId, materialAttributes.value)
  const outcome = addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, undefined, refId)
  if (outcome.ok) mobile.value = 'graph'
  notify(outcome.ok ? `已添加 ${nodeLabel({ kind })} · ${def?.name ?? ''}` : outcome.reason)
}

function spawnAggregateInputNode(portKey: string): void {
  const port = activeAggregate.value?.inputs.find(p => p.key === portKey)
  const outcome = addNode(
    AGGREGATE_INPUT_KIND,
    viewport.value?.centerPoint() ?? { x: 220, y: 160 },
    false,
    undefined,
    portKey,
  )
  if (outcome.ok) mobile.value = 'graph'
  notify(outcome.ok ? `已添加 自定义输入 · ${port?.label ?? portKey}` : outcome.reason)
}

function handleCanvasSelect(id: string): void {
  select(id)
  if (id) inspectorTab.value = 'node'
}

function remove(): void {
  const { removed, keptOutput, keptAggregateAnchor } = removeNode()
  if (removed === 0 && keptAggregateAnchor) notify('自定义节点必须保留专属的「自定义输出」节点')
  else if (removed === 0 && keptOutput) notify('着色器节点图需要至少保留一个材质输出节点')
  else if (removed > 1) notify(`已删除 ${removed} 个节点`)
}

function resetCurrent(): void {
  resetParams()
  notify('已恢复节点默认参数')
}

function handleUploadAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): void {
  const assetId = uploadNodeAsset(nodeId, paramKey, record)
  if (!assetId) {
    notify('无法导入贴图：当前项目贴图资产数量已达上限（32 张）或目标节点不存在')
    return
  }
  notify(`已导入贴图「${record.name}」`)
}

function selectOutputTarget(kind: OutputKind): void {
  gpu.setPreferredOutput(kind)
  const target = graph.value.nodes.find(n => n.kind === kind)
  if (target) select(target.id)
}

// ── 自定义节点工作流动作 ───────────────────────────────────────────────────

function handleCreateAggregate(): void {
  const created = createAggregate({ enter: true })
  if (!created) {
    notify('当前项目自定义节点数量已达上限（64 个），请先清理旧条目')
    return
  }
  inspectorTab.value = 'aggregate'
  void nextTick(() => viewport.value?.fit())
  notify(`已新建自定义节点「${created.name}」并进入编辑`)
}

function handleEnterAggregate(id: string): void {
  if (enterAggregate(id)) {
    void nextTick(() => viewport.value?.fit())
  }
}

function handleExitAggregate(toDepth?: number): void {
  exitAggregate(toDepth)
  void nextTick(() => viewport.value?.fit())
}

function handleSpawnAggregate(id: string): void {
  add(aggregateKindOf(id))
}

function handleDuplicateAggregate(id: string): void {
  const copy = duplicateAggregate(id)
  if (copy) notify(`已复制自定义节点「${copy.name}」`)
  else notify('无法复制：当前项目自定义节点数量已达上限（64 个）')
}

function handleDeleteAggregate(id: string): void {
  const target = docAggregates.value.find(a => a.id === id)
  if (deleteAggregate(id)) {
    notify(`已删除自定义节点「${target?.name ?? ''}」`)
  }
}

function handleSaveAggregateToLibrary(id: string): void {
  const target = docAggregates.value.find(a => a.id === id)
  const res = saveAggregateToLibrary(id)
  if (res.ok) {
    notify(`已保存「${target?.name ?? '自定义节点'}」到个人自定义节点库`)
  } else {
    notify(res.reason)
  }
}

function handleDeleteLibraryAggregate(id: string): void {
  deleteLibraryAggregate(id)
  notify('已从个人自定义节点库移除')
}

function handleQuickAddAggregatePort(direction: 'input' | 'output'): void {
  const id = activeAggregateId.value
  if (!id) return
  const key = addAggregatePort(id, direction)
  if (key) {
    inspectorTab.value = 'aggregate'
    notify(direction === 'input' ? '已新增自定义输入端口' : '已新增自定义输出端口')
  }
}

function handleExportAggregateJson(aggId: string): void {
  const agg = availableAggregates.value.find(a => a.id === aggId)
  if (!agg) return
  try {
    const jsonText = serializeAggregateDocument(agg, availableAggregates.value)
    const file = new Blob([jsonText], { type: 'application/json' })
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = `${agg.name}.custom-node.starry.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
    notify(`已导出自定义节点「${agg.name}」`)
  } catch {
    notify('导出自定义节点文件失败')
  }
}

async function handleImportAggregateJson(file: File): Promise<void> {
  try {
    if (file.size > 16_000_000) {
      notify('文件过大（超过 16 MB 上限），已拒绝加载')
      return
    }
    const parsed = parseAggregateImportDetailed(await file.text())
    if (!parsed.ok) {
      notify(parsed.error)
      return
    }
    const importRes = importAggregateBundle(parsed.root, parsed.bundle)
    if (!importRes.ok) {
      notify(importRes.reason)
      return
    }
    const { imported, libraryWarning } = importRes
    if (libraryWarning) {
      notify(`已导入自定义节点「${imported.name}」至当前项目（个人库提示：${libraryWarning}）`)
    } else if (parsed.conversion.versionIncompatible || parsed.conversion.converted) {
      notify(`已自动兼容转换并通过全部节点检查，导入自定义节点「${imported.name}」`)
    } else {
      notify(`已导入自定义节点「${imported.name}」并存入个人自定义节点库`)
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : '无法解析自定义节点文件')
  }
}

// ── 文档切换与导出动作 ───────────────────────────────────────────────────────

function applyPreferredModeForDocument(nextDoc: DocumentState): void {
  if (nextDoc.mode === 'aggregate') {
    mode.value = 'plane'
    inspectorTab.value = 'aggregate'
    return
  }
  const preferred: OutputKind = nextDoc.graph.nodes.some(n => n.kind === 'mrtOutput')
    ? 'mrtOutput'
    : 'materialOutput'
  previewChannel.value = 'target0'
  gpu.setPreferredOutput(preferred)
  mode.value = 'sphere'
  lastShaderPreviewMode.value = 'sphere'
  if (inspectorTab.value === 'aggregate' && !(nextDoc.aggregates?.length)) {
    inspectorTab.value = 'node'
  }
}

function fitNewDocument(): void {
  restart()
  void nextTick(() => viewport.value?.fit())
}

function openShowcaseCase(id: ShowcaseId): void {
  const item = showcaseInfo(id)
  const payload = showcaseDocument(id)
  const nextDoc: DocumentState = {
    mode: 'shader',
    name: item.title,
    preset: id,
    graph: payload.graph,
    ...(payload.aggregates?.length ? { aggregates: [...payload.aggregates] } : {}),
  }
  replaceDocument(nextDoc)
  applyPreferredModeForDocument(nextDoc)
  switchView('studio')
  fitNewDocument()
  notify(`已载入案例「${item.title}」，可撤销此操作`)
}

function importDocument(next: DocumentState): void {
  replaceDocument(next)
  applyPreferredModeForDocument(next)
  fitNewDocument()
}

function createNewAggregateDoc(): void {
  const starter = createStarterAggregateDef({ name: '新建自定义节点', en: 'Custom Node' })
  const nextDoc: DocumentState = {
    mode: 'aggregate',
    name: starter.name,
    rootAggregateId: starter.id,
    aggregates: [starter],
    graph: defaultMaterialGraph(),
  }
  replaceDocument(nextDoc)
  applyPreferredModeForDocument(nextDoc)
  fitNewDocument()
  notify('已创建纯运算自定义节点，可撤销此操作')
}

function createNewMaterialDoc(): void {
  const nextDoc: DocumentState = {
    mode: 'shader',
    name: '新建常规 3D 着色器',
    graph: defaultMaterialGraph(),
  }
  replaceDocument(nextDoc)
  applyPreferredModeForDocument(nextDoc)
  fitNewDocument()
  notify('已创建常规单目标着色器节点图，可撤销此操作')
}

function createNewMrtMaterialDoc(): void {
  const nextDoc: DocumentState = {
    mode: 'shader',
    name: '新建 MRT 物理着色器',
    graph: defaultMrtMaterialGraph(),
  }
  replaceDocument(nextDoc)
  applyPreferredModeForDocument(nextDoc)
  fitNewDocument()
  notify('已创建多渲染目标 MRT 着色器节点图，可撤销此操作')
}

function focusLibrary(): void {
  leftCollapsed.value = false
  mobile.value = 'library'
  library.value?.focusSearch()
}

async function exportPngAction(size: number): Promise<void> {
  const activeKind = gpu.activeOutputKind.value
  const bakeChannel: BakeChannel =
    activeKind === 'aggregateOutput'
      ? 'aggregate'
      : activeKind === 'mrtOutput'
        ? previewChannel.value === 'quad'
          ? 'target0'
          : previewChannel.value
        : 'target0'
  const baseName = activeMode.value === 'aggregate' ? (activeAggregate.value?.name ?? doc.value.name) : doc.value.name
  const suffix =
    activeKind === 'mrtOutput' && bakeChannel !== 'target0'
      ? `_${bakeChannel}.png`
      : '.png'
  await gpu.exportPNG(size, seconds.value, baseName + suffix, bakeChannel)
}

async function exportMrtZipAction(size: number): Promise<void> {
  await gpu.exportMrtZip(size, seconds.value, doc.value.name)
}

function exportTslAction(): void {
  const out = gpu.outputNode()
  const exportName =
    activeMode.value === 'aggregate' ? (activeAggregate.value?.name ?? doc.value.name) : doc.value.name
  downloadTslModuleFile(
    resolved.value,
    out?.id,
    exportName,
    envIntensity.value,
    {
      uniforms: doc.value.uniforms,
      attributes: doc.value.attributes,
    },
    availableAggregates.value,
    activeAggregate.value,
  )
}

useStudioShortcuts({
  isActive: () => view.value === 'studio' && !dialogs.value?.isOpen(),
  onEscape: () => {
    expanded.value = false
  },
  onUndo: undo,
  onRedo: redo,
  onSelectAll: () => selectMany(graph.value.nodes.map(n => n.id)),
  onFocusLibrary: focusLibrary,
  onRemove: remove,
  onFit: () => viewport.value?.fit(true),
  onOpenHelp: () => dialogs.value?.open('help'),
  onToggleLibrary: () => {
    leftCollapsed.value = !leftCollapsed.value
  },
  onToggleInspector: () => {
    rightCollapsed.value = !rightCollapsed.value
  },
  onToggleGalaxy: () => viewport.value?.toggleGalaxy(),
})

onMounted(() => {
  const notice = consumeStartupNotice()
  if (notice) notify(notice)
})

onBeforeUnmount(() => clearTimeout(toastTimer))
</script>

<template>
  <div class="studio">
    <StudioTopbar
      :view="view"
      :mobile="mobile"
      :doc-name="doc.name"
      :pipeline-badge="pipelineShortBadge"
      :save-status="saveStatus"
      :showcase-count="showcaseCases.length"
      @switch-view="switchView"
      @update:mobile="mobile = $event"
      @open-dialog="dialogs?.open($event)"
    />

    <ShowcaseGallery v-if="view === 'showcase'" :active-preset="doc.preset" @open="openShowcaseCase" />

    <main
      v-else
      class="workbench"
      :class="{ 'left-collapsed': leftCollapsed, 'right-collapsed': rightCollapsed }"
      :data-mobile="mobile"
    >
      <NodeLibrary
        ref="library"
        :mode="activeMode"
        :doc-aggregates="docAggregates"
        :library-aggregates="libraryAggregates"
        :active-aggregate-id="activeAggregateId"
        :registry-tick="registryTick"
        @add="add"
        @create-aggregate="handleCreateAggregate"
        @edit-aggregate="handleEnterAggregate"
      />

      <section class="workspace">
        <WorkspaceHeader
          :left-collapsed="leftCollapsed"
          :right-collapsed="rightCollapsed"
          :mode="activeMode"
          :breadcrumbs="editBreadcrumbs"
          :can-exit-aggregate="canExitAggregate"
          :has-vertex-output="hasVertexOutput"
          :compiling-count="compilingCount"
          :gpu-initializing="gpuStatus === 'initializing'"
          :node-count="graph.nodes.length"
          :edge-count="graph.edges.length"
          :selected-count="selectedIds.size"
          :can-undo="canUndo"
          :can-redo="canRedo"
          @toggle-left="leftCollapsed = !leftCollapsed"
          @toggle-right="rightCollapsed = !rightCollapsed"
          @focus-library="focusLibrary"
          @exit-aggregate="handleExitAggregate"
          @undo="undo"
          @redo="redo"
        />

        <div class="canvas-wrap">
          <GraphCanvas
            ref="viewport"
            :graph="resolved"
            :selected="selected"
            :selected-ids="selectedIds"
            :connect="connect"
            :compatible-ports="compatiblePorts"
            :material-uniforms="materialUniforms"
            :material-attributes="materialAttributes"
            :aggregate-inputs="activeAggregate?.inputs"
            :registry-tick="registryTick"
            @select="handleCanvasSelect"
            @select-many="selectMany"
            @move="move"
            @move-many="moveMany"
            @disconnect="disconnect"
            @add="focusLibrary"
            @drop-node="addAt"
            @toggle-preview="togglePreview"
            @toggle-preview-shape="togglePreviewShape"
            @edit-param="editNodeParam"
            @finish-edit="endTransaction"
            @enter-aggregate="handleEnterAggregate"
          />
        </div>
      </section>

      <aside class="inspector-panel">
        <MaterialPreviewPanel
          :mode="mode"
          :resolution="previewResolution"
          :expanded="expanded"
          :has-time-node="hasTimeNode"
          :playing="playing"
          :seconds="seconds"
          :last-error="gpu.ctx.lastError.value"
          :active-output-kind="gpu.activeOutputKind.value"
          :present-outputs="presentOutputs"
          :material-color-connected="materialColorConnected"
          :channel="previewChannel"
          :env-intensity="envIntensity"
          :aggregate-outputs="activeAggregate?.outputs"
          :aggregate-output-port="aggregateOutputPort"
          @update:mode="mode = $event"
          @update:resolution="previewResolution = $event"
          @update:expanded="expanded = $event"
          @update:channel="previewChannel = $event"
          @update:env-intensity="envIntensity = $event"
          @update:aggregate-output-port="aggregateOutputPort = $event"
          @select-output="selectOutputTarget"
          @play="play"
          @seek="seek"
        />
        <div
          class="inspector-tabs"
          :class="{ 'is-three': activeMode === 'shader' }"
          role="tablist"
          aria-label="右侧检查器面板切换"
        >
          <button
            type="button"
            role="tab"
            :class="{ active: inspectorTab === 'node' }"
            :aria-selected="inspectorTab === 'node'"
            @click="inspectorTab = 'node'"
          >
            <Icon name="sliders" :size="13" />
            <span>{{ activeMode === 'shader' ? '节点' : '节点检查器' }}</span>
          </button>
          <button
            v-if="activeMode === 'shader'"
            type="button"
            role="tab"
            :class="{ active: inspectorTab === 'material' }"
            :aria-selected="inspectorTab === 'material'"
            @click="inspectorTab = 'material'"
          >
            <Icon name="layers" :size="13" />
            <span>材质定义</span>
            <small v-if="materialUniforms.length + materialAttributes.length > 0" class="tab-badge">
              {{ materialUniforms.length + materialAttributes.length }}
            </small>
          </button>
          <button
            type="button"
            role="tab"
            :class="{ active: inspectorTab === 'aggregate' }"
            :aria-selected="inspectorTab === 'aggregate'"
            @click="inspectorTab = 'aggregate'"
          >
            <Icon name="aggregate" :size="13" />
            <span>{{ activeMode === 'aggregate' ? '节点接口' : '自定义节点' }}</span>
            <small v-if="activeMode === 'shader' && docAggregates.length > 0" class="tab-badge">
              {{ docAggregates.length }}
            </small>
          </button>
        </div>

        <NodeInspector
          v-if="inspectorTab === 'node'"
          :current="current"
          :selected-count="selectedIds.size"
          :output-count="outputNodeCount"
          :driven-inputs="drivenInputs"
          :driven-states="drivenStates"
          :compatible-signatures="compatibleNodeSignatures"
          :is-spatial="currentIsSpatial"
          :assets="doc.assets"
          :material-uniforms="materialUniforms"
          :material-attributes="materialAttributes"
          :aggregate-inputs="activeAggregate?.inputs"
          @edit="editNodeParam"
          @upload-asset="handleUploadAsset"
          @change-signature="setNodeSignature"
          @bind-material-def="bindNodeMaterialDef"
          @bind-aggregate-input="bindNodeAggregateInput"
          @open-material-defs="inspectorTab = 'material'"
          @enter-aggregate="handleEnterAggregate"
          @open-aggregate-panel="inspectorTab = 'aggregate'"
          @quick-add-aggregate-port="handleQuickAddAggregatePort"
          @finish="endTransaction"
          @reset="resetCurrent"
          @remove="remove"
        />
        <MaterialDefsPanel
          v-else-if="inspectorTab === 'material' && activeMode === 'shader'"
          :uniforms="materialUniforms"
          :attributes="materialAttributes"
          :nodes="graph.nodes"
          @add-uniform="addMaterialUniform($event)"
          @update-uniform="(id, patch) => updateMaterialUniform(id, patch)"
          @remove-uniform="removeMaterialUniform"
          @add-attribute="addMaterialAttribute($event)"
          @update-attribute="(id, patch) => updateMaterialAttribute(id, patch)"
          @remove-attribute="removeMaterialAttribute"
          @spawn-node="spawnMaterialDefNode"
          @finish="endTransaction"
        />
        <AggregatePanel
          v-else
          :mode="activeMode"
          :active-aggregate="activeAggregate"
          :can-exit="canExitAggregate"
          :doc-aggregates="docAggregates"
          :library-aggregates="libraryAggregates"
          :nodes="graph.nodes"
          :root-aggregate-id="docMode === 'aggregate' ? doc.rootAggregateId : undefined"
          @exit="handleExitAggregate"
          @create="handleCreateAggregate"
          @enter="handleEnterAggregate"
          @spawn="handleSpawnAggregate"
          @duplicate="handleDuplicateAggregate"
          @delete="handleDeleteAggregate"
          @update-meta="(id, patch) => updateAggregateMeta(id, patch)"
          @add-port="(id, dir) => addAggregatePort(id, dir)"
          @update-port="(id, dir, key, patch) => updateAggregatePort(id, dir, key, patch)"
          @remove-port="(id, dir, key) => removeAggregatePort(id, dir, key)"
          @move-port="(id, dir, key, delta) => moveAggregatePort(id, dir, key, delta)"
          @spawn-input-node="spawnAggregateInputNode"
          @save-library="handleSaveAggregateToLibrary"
          @delete-library="handleDeleteLibraryAggregate"
          @export-json="handleExportAggregateJson"
          @import-json="handleImportAggregateJson"
          @finish="endTransaction"
        />
      </aside>
    </main>

    <GpuRecoveryOverlay
      v-if="showRecoveryOverlay"
      :status="gpuStatus"
      :status-label="statusLabel"
      @retry="gpu.ctx.retry()"
    />

    <div v-if="toast" class="toast" role="status">
      <Icon name="activity" :size="15" />
      {{ toast }}
    </div>

    <StudioDialogs
      ref="dialogs"
      :doc="doc"
      :active-mode="activeMode"
      :resolution="exportResolution"
      :has-time-node="hasTimeNode"
      :gpu-status="gpuStatus"
      :has-mrt-output="hasMrtOutput"
      :export-png-action="exportPngAction"
      :export-mrt-zip-action="exportMrtZipAction"
      :export-tsl-action="exportTslAction"
      @update:resolution="exportResolution = $event"
      @rename="renameDocument"
      @import="importDocument"
      @new-aggregate="createNewAggregateDoc"
      @new-material="createNewMaterialDoc"
      @new-mrt-material="createNewMrtMaterialDoc"
      @notify="notify"
    />
  </div>
</template>

<style scoped>
.inspector-tabs {
  flex: none;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 7px 14px;
  background: #0a0f18;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.inspector-tabs.is-three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.inspector-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 27px;
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 560;
  white-space: nowrap;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
.inspector-tabs button:hover {
  color: var(--text-1);
  background: var(--raised);
}
.inspector-tabs button.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.inspector-tabs button.active svg {
  color: var(--accent);
}
.tab-badge {
  padding: 0 4px;
  border-radius: 999px;
  background: rgba(8, 22, 32, 0.72);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font: 10px/15px var(--mono);
}
</style>
