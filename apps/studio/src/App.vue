<script setup lang="ts">
/**
 * 繁星（Starry）应用根外壳组件。
 * 统一编排「着色器编辑」与「自定义聚合节点（纯运算子图）」双工作流，
 * 协调共享 WebGPU 渲染服务、全局动画时钟、偏好持久化、快捷键绑定并通过 `editorContextKey` 向业务面板注入领域上下文。
 */

import { computed, inject, nextTick, onMounted, provide, ref, watch } from 'vue'
import {
  AGGREGATE_INPUT_KIND,
  aggregateKindOf,
  createStarterAggregateDef,
  defaultMaterialGraph,
  defaultMrtMaterialGraph,
  definitionOf,
  isOutputKind,
  nodeLabel,
  type Edge,
  type Kind,
  type OutputKind,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from './graph'
import {
  downloadTslModuleFile,
  gpuServiceKey,
  type BakeChannel,
  type PreviewChannel,
  type PreviewMode,
  type TextureAssetRecord,
  type ToneMappingMode,
} from './gpu'
import { showcaseDocument, showcaseInfo, type ShowcaseId } from './showcase'
import {
  parseAggregateImportDetailed,
  serializeAggregateDocument,
  type DocumentState,
} from './editor/document/DocumentCodec'
import { MAX_DOCUMENT_ASSETS, MAX_IMPORT_FILE_BYTES } from './editor/document/DocumentLimits'
import { resolveNodeDrivenStates } from './editor/inspector/DrivenValues'
import { useMcpBridge } from './editor/mcp/useMcpBridge'
import { usePlayback } from './editor/preview/usePlayback'
import type { SceneModelTextureCatalogItem } from './editor/scene/modelTextureCatalog'
import { useSceneEditor } from './editor/scene/useSceneEditor'
import {
  editorContextKey,
  type DialogKind,
  type InspectorTab,
  type MobileTab,
} from './editor/state/editorContext'
import { useGpuGraphSync } from './editor/state/useGpuGraphSync'
import { useGraphEditor } from './editor/state/useGraphEditor'
import { useStudioPreferences } from './editor/state/useStudioPreferences'
import { useStudioShortcuts } from './editor/state/useStudioShortcuts'
import { useStudioView } from './editor/state/useStudioView'
import { useToast } from './editor/state/useToast'
import { downloadTextFile } from './utils/download'
import GraphCanvas from './components/canvas/GraphCanvas.vue'
import Icon from './components/common/Icon.vue'
import AggregatePanel from './components/inspector/AggregatePanel.vue'
import MaterialDefsPanel from './components/inspector/MaterialDefsPanel.vue'
import NodeInspector from './components/inspector/NodeInspector.vue'
import NodeLibrary from './components/library/NodeLibrary.vue'
import MaterialPreviewPanel from './components/preview/MaterialPreviewPanel.vue'
import GpuRecoveryOverlay from './components/shell/GpuRecoveryOverlay.vue'
import StudioDialogs from './components/shell/StudioDialogs.vue'
import StudioTopbar from './components/shell/StudioTopbar.vue'
import WorkspaceHeader from './components/shell/WorkspaceHeader.vue'
import SceneWorkspace from './components/scene/SceneWorkspace.vue'
import ShowcaseGallery from './components/showcase/ShowcaseGallery.vue'

const injectedGpu = inject(gpuServiceKey)
if (!injectedGpu) throw new Error('缺少 GPUService 上下文')
const gpu = injectedGpu

const viewport = ref<InstanceType<typeof GraphCanvas>>()
const library = ref<InstanceType<typeof NodeLibrary>>()
const previewPanel = ref<InstanceType<typeof MaterialPreviewPanel>>()
const dialogs = ref<InstanceType<typeof StudioDialogs>>()

// ==================== 编辑器状态、偏好与视图模式装配 ====================

const editor = useGraphEditor()
const {
  doc,
  activeMode,
  activeAggregateId,
  activeAggregate,
  docAggregates,
  availableAggregates,
  registryTick,
  graph,
  materialUniforms,
  materialAttributes,
  resolved,
  selected,
  selectedIds,
  current,
} = editor

const { envIntensity, toneMapping, exposure, previewResolution, exportResolution } = useStudioPreferences()
const { toast, notify } = useToast()

const scene = useSceneEditor({
  gpu,
  envIntensity,
  toneMapping,
  exposure,
  notify,
})

const mode = ref<PreviewMode>(activeMode.value === 'aggregate' ? 'plane' : 'sphere')
const scenePreviewActive = ref(false)
const lastShaderPreviewMode = ref<PreviewMode>('sphere')
const previewChannel = ref<PreviewChannel>('target0')
const aggregateOutputPort = ref('')
const expanded = ref(false)
const leftCollapsed = ref(false)
const rightCollapsed = ref(false)
const inspectorTab = ref<InspectorTab>('node')
const mobile = ref<MobileTab>('graph')

const { view, switchView } = useStudioView({
  onSwitchView: next => {
    expanded.value = false
    if (next !== 'scene' && !scene.sceneContext.value) {
      scene.renderer.sleep()
    }
    if (next === 'scene') {
      void editor.persistNow()
      void scene.ensureActiveScene()
    }
  },
  onReturnToStudio: () => {
    viewport.value?.fit()
  },
})

// ==================== 管线输出形态与动画时钟驱动 ====================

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
  if (!isOutputKind(activeKind)) return true
  const outNode = resolved.value.nodes.find(n => n.kind === activeKind)
  if (!outNode) return false
  return resolved.value.edges.some(e => e.to === outNode.id && e.input === 'color')
})
const pipelineShortBadge = computed(() => {
  if (activeMode.value === 'aggregate') return '自定义节点'
  return gpu.activeOutputKind.value === 'mrtOutput' ? '3D MRT' : '3D PBR'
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
  return graph.value.nodes.some(n => Boolean(definitionOf(n.kind).animated))
})
const studioTimeActive = computed(() => view.value === 'studio' && hasTimeNode.value)
const { seconds, playing, play, seek, restart } = usePlayback(studioTimeActive)

useGpuGraphSync({
  gpu,
  doc,
  availableAggregates,
  activeAggregateId,
  activeAggregate,
  registryTick,
  resolved,
  selected,
  previewChannel,
  aggregateOutputPort,
  envIntensity,
  toneMapping,
  exposure,
  seconds,
})

// 当从场景跳转编辑某个着色器项目 P 时，把工作台已求解图与参数实时推送给场景的 ShaderRuntime P（改参数零重编译）
function pushLiveGraphToScene(): void {
  const ctx = scene.sceneContext.value
  if (!ctx || editor.currentProjectId.value !== ctx.projectId || activeMode.value !== 'shader') return
  scene.renderer.pushLiveShaderUpdate(
    ctx.projectId,
    {
      graph: resolved.value,
      uniforms: doc.value.uniforms,
      attributes: doc.value.attributes,
      aggregates: availableAggregates.value,
    },
    doc.value.assets,
  )
}

watch(
  [resolved, () => doc.value.uniforms, () => doc.value.attributes, availableAggregates, () => doc.value.assets],
  () => pushLiveGraphToScene(),
  { deep: true },
)

watch(
  () => resolved.value.nodes.map(n => n.params),
  () => pushLiveGraphToScene(),
  { deep: true },
)

watch(seconds, t => {
  if (view.value === 'studio' && scenePreviewActive.value && scene.sceneContext.value) {
    scene.renderer.setSeconds(t)
  }
})

// 切换到不同项目时自动清理失效的 sceneContext
watch(
  () => editor.currentProjectId.value,
  nextId => {
    if (scene.sceneContext.value && scene.sceneContext.value.projectId !== nextId) {
      scene.clearSceneContext()
      scenePreviewActive.value = false
    }
  },
)

// 着色器与自定义节点模式切换时，保持预览几何体模式与右侧检查器页签一致合理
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
    if (isOutputKind(nextKind) && mode.value === 'plane' && activeMode.value === 'shader') {
      mode.value = 'sphere'
    } else if (nextKind === 'aggregateOutput' && mode.value !== 'plane' && mode.value !== 'sphere') {
      mode.value = 'plane'
    }
  },
)

const gpuStatus = computed(() => gpu.ctx.status.value)
const compilingCount = computed(() => gpu.compilingNodes.value.size + (gpu.mainCompiling.value ? 1 : 0))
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

// ==================== 节点图操作、贴图上传与自定义聚合节点指令 ====================

function openDialog(kind: DialogKind): void {
  void dialogs.value?.open(kind)
}

function focusLibrary(): void {
  leftCollapsed.value = false
  mobile.value = 'library'
  void library.value?.focusSearch()
}

function add(kind: Kind, signature?: string): void {
  const outcome = editor.addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, signature)
  mobile.value = 'graph'
  if (outcome.ok) inspectorTab.value = 'node'
  notify(outcome.ok ? '已添加' + nodeLabel({ kind, signature }) : outcome.reason)
}

function addAt(kind: Kind, x: number, y: number, signature?: string): void {
  const outcome = editor.addNode(kind, { x, y }, true, signature)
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
      ? materialUniforms.value.find(u => u.id === refId)
      : materialAttributes.value.find(a => a.id === refId)
  const outcome = editor.addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, undefined, refId)
  if (outcome.ok) mobile.value = 'graph'
  notify(outcome.ok ? `已添加 ${nodeLabel({ kind })} · ${def?.name ?? ''}` : outcome.reason)
}

function spawnAggregateInputNode(portKey: string): void {
  const port = activeAggregate.value?.inputs.find(p => p.key === portKey)
  const outcome = editor.addNode(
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
  editor.select(id)
  if (id) inspectorTab.value = 'node'
}

function handleSelectFrame(id: string): void {
  editor.selectFrame(id)
  if (id) inspectorTab.value = 'node'
}

function addCommentFrame(): void {
  editor.createEmptyFrame(viewport.value?.centerPoint() ?? { x: 220, y: 160 })
  inspectorTab.value = 'node'
  notify('已创建注释框架')
}

function groupSelectionWithFrame(): void {
  const count = selectedIds.value.size
  editor.createFrameAroundSelection(selectedIds.value, viewport.value?.centerPoint() ?? { x: 220, y: 160 })
  inspectorTab.value = 'node'
  notify(count > 0 ? `已为 ${count} 个节点创建框架注释` : '已创建注释框架')
}

function handleInsertReroute(edge: Edge, worldPt: { x: number; y: number }): void {
  const id = editor.insertRerouteOnEdge(edge, worldPt)
  if (id) {
    inspectorTab.value = 'node'
    notify('已插入中继点')
  }
}

function remove(hardDelete = false): void {
  if (editor.selectedFrameId.value) {
    if (editor.removeFrame()) notify('已删除框架注释（框内节点已保留）')
    return
  }
  const { removed, dissolvedReroutes, keptOutput, keptAggregateAnchor } = editor.removeNode({ hardDelete })
  if (removed === 0 && keptAggregateAnchor) notify('自定义节点必须保留专属的「自定义输出」节点')
  else if (removed === 0 && keptOutput) notify('着色器节点图需要至少保留一个材质输出节点')
  else if (dissolvedReroutes > 0 && dissolvedReroutes === removed) {
    notify(dissolvedReroutes > 1 ? `已溶解 ${dissolvedReroutes} 个中继点` : '已溶解中继点')
  } else if (removed > 1) notify(`已删除 ${removed} 个节点`)
}

function resetCurrent(): void {
  editor.resetParams()
  notify('已恢复节点默认参数')
}

function uploadAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): void {
  const assetId = editor.uploadNodeAsset(nodeId, paramKey, record)
  if (!assetId) {
    notify('无法导入贴图：当前项目贴图资产数量已达上限（32 张）或目标节点不存在')
    return
  }
  notify(`已导入贴图「${record.name}」`)
}

function uploadUniformAsset(uniformId: string, record: TextureAssetRecord): void {
  const assetId = editor.uploadMaterialUniformAsset(uniformId, record)
  if (!assetId) {
    notify(`无法导入贴图：当前项目贴图资产数量已达上限（${MAX_DOCUMENT_ASSETS} 张）或目标自定义输入不存在`)
    return
  }
  notify(`已导入贴图「${record.name}」`)
}

function selectUniformAsset(
  uniformId: string,
  assetId: string,
  samplerMeta?: {
    readonly colorSpace?: TextureColorSpace | undefined
    readonly wrap?: TextureWrapMode | undefined
    readonly filter?: TextureFilterMode | undefined
  },
): void {
  if (assetId.startsWith('asset:') && !Object.hasOwn(doc.value.assets ?? {}, assetId)) {
    const fromScene = scene.availableSceneDoc.value.assets?.[assetId]
    if (fromScene) {
      const ok = editor.adoptMaterialUniformAsset(uniformId, assetId, fromScene, samplerMeta)
      editor.endTransaction()
      if (!ok) {
        notify(`无法引用模型贴图：当前着色器贴图资产已达上限（${MAX_DOCUMENT_ASSETS} 张）`)
      }
      return
    }
  }
  editor.updateMaterialUniform(uniformId, {
    value: assetId,
    ...(samplerMeta?.colorSpace !== undefined ? { colorSpace: samplerMeta.colorSpace } : {}),
    ...(samplerMeta?.wrap !== undefined ? { wrap: samplerMeta.wrap } : {}),
    ...(samplerMeta?.filter !== undefined ? { filter: samplerMeta.filter } : {}),
  })
  editor.endTransaction()
}

function importSceneTextureAsUniform(item: SceneModelTextureCatalogItem): void {
  const res = editor.createMaterialUniformFromAsset(item.assetId, item.record, {
    name: item.suggestedUniformName,
    colorSpace: item.colorSpace,
    wrap: item.wrap,
    filter: item.filter,
  })
  editor.endTransaction()
  if (!res.ok) {
    notify(res.reason)
    return
  }
  notify(`已引入模型贴图「${item.name}」为自定义输入 ${res.name}`)
}

function importSceneTexturesBatch(items: readonly SceneModelTextureCatalogItem[]): void {
  const boundAssetIds = new Set(
    materialUniforms.value
      .filter(u => u.type === 'texture2d' && typeof u.value === 'string')
      .map(u => String(u.value)),
  )
  const batchTx = `batch-scene-tex:${Date.now()}`
  let added = 0
  let lastError = ''
  for (const item of items) {
    if (boundAssetIds.has(item.assetId)) continue
    const res = editor.createMaterialUniformFromAsset(item.assetId, item.record, {
      name: item.suggestedUniformName,
      colorSpace: item.colorSpace,
      wrap: item.wrap,
      filter: item.filter,
      txKey: batchTx,
    })
    if (res.ok) {
      boundAssetIds.add(item.assetId)
      added++
    } else {
      lastError = res.reason
      break
    }
  }
  editor.endTransaction()
  if (added > 0) {
    notify(lastError ? `已引入 ${added} 张模型贴图（部分受上限跳过：${lastError}）` : `已一键引入 ${added} 张场景模型贴图`)
  } else {
    notify(lastError || '所选场景模型贴图均已在当前着色器中引用')
  }
}

function selectOutputTarget(kind: OutputKind): void {
  gpu.setPreferredOutput(kind)
  const target = graph.value.nodes.find(n => n.kind === kind)
  if (target) editor.select(target.id)
}

function createAggregate(): void {
  const created = editor.createAggregate({ enter: true })
  if (!created) {
    notify('当前项目自定义节点数量已达上限（64 个），请先清理旧条目')
    return
  }
  inspectorTab.value = 'aggregate'
  void nextTick(() => viewport.value?.fit())
  notify(`已新建自定义节点「${created.name}」并进入编辑`)
}

function enterAggregate(id: string): void {
  if (editor.enterAggregate(id)) {
    void nextTick(() => viewport.value?.fit())
  }
}

function exitAggregate(toDepth?: number): void {
  editor.exitAggregate(toDepth)
  void nextTick(() => viewport.value?.fit())
}

function spawnAggregate(id: string): void {
  add(aggregateKindOf(id))
}

function duplicateAggregate(id: string): void {
  const copy = editor.duplicateAggregate(id)
  if (copy) notify(`已复制自定义节点「${copy.name}」`)
  else notify('无法复制：当前项目自定义节点数量已达上限（64 个）')
}

function deleteAggregate(id: string): void {
  const target = docAggregates.value.find(a => a.id === id)
  if (editor.deleteAggregate(id)) {
    notify(`已删除自定义节点「${target?.name ?? ''}」`)
  }
}

function saveAggregateToLibrary(id: string): void {
  const target = docAggregates.value.find(a => a.id === id)
  const res = editor.saveAggregateToLibrary(id)
  notify(res.ok ? `已保存「${target?.name ?? '自定义节点'}」到个人自定义节点库` : res.reason)
}

function deleteLibraryAggregate(id: string): void {
  editor.deleteLibraryAggregate(id)
  notify('已从个人自定义节点库移除')
}

function quickAddAggregatePort(direction: 'input' | 'output'): void {
  const id = activeAggregateId.value
  if (!id) return
  if (editor.addAggregatePort(id, direction)) {
    inspectorTab.value = 'aggregate'
    notify(direction === 'input' ? '已新增自定义输入端口' : '已新增自定义输出端口')
  }
}

function exportAggregateJson(aggId: string): void {
  const agg = availableAggregates.value.find(a => a.id === aggId)
  if (!agg) return
  try {
    const jsonText = serializeAggregateDocument(agg, availableAggregates.value)
    downloadTextFile(jsonText, `${agg.name}.custom-node.starry.json`, 'application/json')
    notify(`已导出自定义节点「${agg.name}」`)
  } catch {
    notify('导出自定义节点文件失败')
  }
}

async function importAggregateJson(file: File): Promise<void> {
  try {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      notify('文件过大（超过 16 MB 上限），已拒绝加载')
      return
    }
    const parsed = parseAggregateImportDetailed(await file.text())
    if (!parsed.ok) {
      notify(parsed.error)
      return
    }
    const importRes = editor.importAggregateBundle(parsed.root, parsed.bundle)
    if (!importRes.ok) {
      notify(importRes.reason)
      return
    }
    const { imported, libraryWarning } = importRes
    if (libraryWarning) {
      notify(`已导入自定义节点「${imported.name}」至当前项目（个人库提示：${libraryWarning}）`)
    } else if (parsed.conversion.versionIncompatible || parsed.conversion.converted) {
      notify(`已自动兼容规整并通过全部节点检查，导入自定义节点「${imported.name}」`)
    } else {
      notify(`已导入自定义节点「${imported.name}」并存入个人自定义节点库`)
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : '无法解析自定义节点文件')
  }
}

// ==================== 文档切换、新建工作流与多格式导出 ====================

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

function switchDocument(nextDoc: DocumentState): void {
  editor.createProject(nextDoc)
  applyPreferredModeForDocument(nextDoc)
  restart()
  void nextTick(() => viewport.value?.fit())
}

async function openProjectById(id: string, kind?: 'shader' | 'aggregate' | 'scene'): Promise<void> {
  if (kind === 'scene') {
    const ok = await scene.openSceneById(id)
    if (ok) {
      switchView('scene')
    } else {
      notify('无法打开该场景项目')
    }
    return
  }
  scene.clearSceneContext()
  scenePreviewActive.value = false
  const ok = await editor.openProject(id)
  if (ok) {
    applyPreferredModeForDocument(editor.doc.value)
    switchView('studio')
    restart()
    void nextTick(() => viewport.value?.fit())
  } else {
    notify('无法打开该项目：数据缺失或格式无效')
  }
}

async function createNewSceneProject(): Promise<void> {
  await scene.createNewScene()
  switchView('scene')
  notify('已创建新的 3D 预览场景')
}

async function editShaderFromScene(refId: string): Promise<void> {
  const projectId = await scene.enterEditShaderContext(refId)
  if (!projectId) return
  const ok = await editor.openProject(projectId)
  if (!ok) {
    scene.clearSceneContext()
    notify('无法打开引用的着色器项目：该项目可能已删除或损坏')
    return
  }
  applyPreferredModeForDocument(editor.doc.value)
  scenePreviewActive.value = true
  switchView('studio')
  restart()
  void nextTick(() => {
    viewport.value?.fit()
    pushLiveGraphToScene()
  })
}

async function returnToScene(): Promise<void> {
  await editor.persistNow()
  const targetSceneId = scene.sceneContext.value?.sceneId
  scenePreviewActive.value = false
  scene.clearSceneContext()
  if (targetSceneId) {
    await scene.openSceneById(targetSceneId)
  }
  switchView('scene')
}

function openShowcaseCase(id: ShowcaseId): void {
  const item = showcaseInfo(id)
  const payload = showcaseDocument(id)
  switchDocument({
    mode: 'shader',
    name: item.title,
    preset: id,
    graph: payload.graph,
    ...(payload.aggregates?.length ? { aggregates: [...payload.aggregates] } : {}),
  })
  switchView('studio')
  notify(`已新建并载入案例「${item.title}」，按 Ctrl+Z 可回到上一个项目`)
}

function createNewAggregateDoc(): void {
  const starter = createStarterAggregateDef({ name: '新建自定义节点', en: 'Custom Node' })
  switchDocument({
    mode: 'aggregate',
    name: starter.name,
    rootAggregateId: starter.id,
    aggregates: [starter],
    graph: defaultMaterialGraph(),
  })
  notify('已新建纯运算自定义节点项目，按 Ctrl+Z 可回到上一个项目')
}

function createNewMaterialDoc(): void {
  switchDocument({
    mode: 'shader',
    name: '新建常规 3D 着色器',
    graph: defaultMaterialGraph(),
  })
  notify('已新建常规单目标着色器项目，按 Ctrl+Z 可回到上一个项目')
}

function createNewMrtMaterialDoc(): void {
  switchDocument({
    mode: 'shader',
    name: '新建 MRT 物理着色器',
    graph: defaultMrtMaterialGraph(),
  })
  notify('已新建多渲染目标 MRT 着色器项目，按 Ctrl+Z 可回到上一个项目')
}

async function exportPng(size: number, exportToneMapping?: ToneMappingMode): Promise<void> {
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
  const suffix = activeKind === 'mrtOutput' && bakeChannel !== 'target0' ? `_${bakeChannel}.png` : '.png'
  await gpu.exportPNG(
    size,
    seconds.value,
    baseName + suffix,
    bakeChannel,
    exportToneMapping ?? toneMapping.value,
    exposure.value,
  )
}

async function exportMrtZip(size: number, exportToneMapping?: ToneMappingMode): Promise<void> {
  await gpu.exportMrtZip(size, seconds.value, doc.value.name, exportToneMapping ?? toneMapping.value, exposure.value)
}

function exportTsl(): void {
  const out = gpu.outputNode()
  const exportName =
    activeMode.value === 'aggregate' ? (activeAggregate.value?.name ?? doc.value.name) : doc.value.name
  downloadTslModuleFile(
    resolved.value,
    out?.id,
    exportName,
    envIntensity.value,
    { uniforms: doc.value.uniforms, attributes: doc.value.attributes },
    availableAggregates.value,
    activeAggregate.value,
    toneMapping.value,
  )
}

// ==================== 本地 MCP 桥接与上下文注入 ====================

const mcp = useMcpBridge({
  editor,
  gpu,
  gpuStatus,
  mode,
  previewChannel,
  envIntensity,
  toneMapping,
  exposure,
  aggregateOutputPort,
  hasMrtOutput,
  hasVertexOutput,
  hasTimeNode,
  presentOutputs,
  materialColorConnected,
  playing,
  seconds,
  play,
  seek,
  selectOutputTarget,
  centerPoint: () => viewport.value?.centerPoint() ?? { x: 220, y: 160 },
  fitCanvas: animate => viewport.value?.fit(animate),
  setPreviewCamera: pose => previewPanel.value?.setCamera(pose),
  importDocument: switchDocument,
  createNewMaterialDoc,
  createNewMrtMaterialDoc,
  createNewAggregateDoc,
  enterAggregate,
  exitAggregate,
  notify,
})

// ==================== 向业务面板注入强类型编辑器上下文与全局快捷键 ====================

provide(editorContextKey, {
  editor,
  scene,
  shell: {
    view,
    switchView,
    mobile,
    leftCollapsed,
    rightCollapsed,
    inspectorTab,
    pipelineShortBadge,
    hasMrtOutput,
    hasVertexOutput,
    gpuStatus,
    compilingCount,
    openDialog,
    focusLibrary,
    notify,
  },
  preview: {
    mode,
    scenePreviewActive,
    previewResolution,
    exportResolution,
    expanded,
    previewChannel,
    envIntensity,
    toneMapping,
    exposure,
    aggregateOutputPort,
    hasTimeNode,
    playing,
    seconds,
    lastError: gpu.ctx.lastError,
    activeOutputKind: computed(() => gpu.activeOutputKind.value),
    presentOutputs,
    materialColorConnected,
    play,
    seek,
    selectOutputTarget,
  },
  actions: {
    drivenStates,
    currentIsSpatial,
    add,
    addCommentFrame,
    groupSelectionWithFrame,
    spawnMaterialDefNode,
    spawnAggregateInputNode,
    remove,
    resetCurrent,
    uploadAsset,
    uploadUniformAsset,
    selectUniformAsset,
    importSceneTextureAsUniform,
    importSceneTexturesBatch,
    createAggregate,
    enterAggregate,
    exitAggregate,
    spawnAggregate,
    duplicateAggregate,
    deleteAggregate,
    saveAggregateToLibrary,
    deleteLibraryAggregate,
    quickAddAggregatePort,
    exportAggregateJson,
    importAggregateJson,
    importDocument: switchDocument,
    openProjectById,
    createNewSceneProject,
    editShaderFromScene,
    returnToScene,
    createNewAggregateDoc,
    createNewMaterialDoc,
    createNewMrtMaterialDoc,
    exportPng,
    exportMrtZip,
    exportTsl,
  },
  mcp,
})

useStudioShortcuts({
  isActive: () => view.value === 'studio' && !dialogs.value?.isOpen(),
  onEscape: () => {
    expanded.value = false
  },
  onUndo: editor.undo,
  onRedo: editor.redo,
  onSelectAll: () => editor.selectMany(graph.value.nodes.map(n => n.id)),
  onGroupFrame: groupSelectionWithFrame,
  onFocusLibrary: focusLibrary,
  onRemove: shiftKey => remove(Boolean(shiftKey)),
  onFit: () => viewport.value?.fit(true),
  onOpenHelp: () => openDialog('help'),
  onToggleLibrary: () => {
    leftCollapsed.value = !leftCollapsed.value
  },
  onToggleInspector: () => {
    rightCollapsed.value = !rightCollapsed.value
  },
  onToggleGalaxy: () => viewport.value?.toggleGalaxy(),
})

onMounted(() => {
  const notice = editor.consumeStartupNotice()
  if (notice) notify(notice)
})
</script>

<template>
  <div class="studio">
    <StudioTopbar />

    <ShowcaseGallery
      v-if="view === 'showcase'"
      :active-preset="doc.preset"
      :tone-mapping="toneMapping"
      :exposure="exposure"
      @open="openShowcaseCase"
    />

    <SceneWorkspace v-else-if="view === 'scene'" />

    <main
      v-else
      class="workbench"
      :class="{ 'left-collapsed': leftCollapsed, 'right-collapsed': rightCollapsed }"
      :data-mobile="mobile"
    >
      <NodeLibrary ref="library" />

      <section class="workspace">
        <WorkspaceHeader
          :galaxy-active="viewport?.isGalaxyMode ?? false"
          @toggle-galaxy="viewport?.toggleGalaxy()"
        />

        <div class="canvas-wrap">
          <GraphCanvas
            ref="viewport"
            :graph="resolved"
            :frames="editor.frames.value"
            :selected-frame-id="editor.selectedFrameId.value"
            :selected="selected"
            :selected-ids="selectedIds"
            :connect="editor.connect"
            :compatible-ports="editor.compatiblePorts"
            :material-uniforms="materialUniforms"
            :material-attributes="materialAttributes"
            :aggregate-inputs="activeAggregate?.inputs"
            :registry-tick="registryTick"
            @select="handleCanvasSelect"
            @select-many="editor.selectMany"
            @move="editor.move"
            @move-many="editor.moveMany"
            @disconnect="editor.disconnect"
            @insert-reroute="handleInsertReroute"
            @select-frame="handleSelectFrame"
            @rename-frame="(id, title) => editor.updateFrameMeta(id, { title })"
            @move-frame-with-nodes="editor.moveFramesAndNodes"
            @resize-frame="editor.resizeFrame"
            @add="focusLibrary"
            @drop-node="addAt"
            @toggle-preview="editor.togglePreview"
            @toggle-preview-shape="editor.togglePreviewShape"
            @edit-param="editor.editNodeParam"
            @finish-edit="editor.endTransaction"
            @enter-aggregate="enterAggregate"
          />
        </div>
      </section>

      <aside class="inspector-panel">
        <MaterialPreviewPanel ref="previewPanel" />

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

        <NodeInspector v-if="inspectorTab === 'node'" />
        <MaterialDefsPanel v-else-if="inspectorTab === 'material' && activeMode === 'shader'" />
        <AggregatePanel v-else />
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

    <StudioDialogs ref="dialogs" />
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
