<script setup lang="ts">
/**
 * 繁星（Starry）应用根外壳组件。
 * 负责编排节点图编辑器状态、共享 WebGPU 渲染服务、全局动画时钟、可折叠三栏工作台、
 * 快捷键绑定及文档/导出弹窗，具体画布工具条与各面板渲染由独立子组件承载。
 */

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  defaultGraph,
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
import { showcaseCases, showcaseGraph, showcaseInfo, type ShowcaseId } from './showcase'
import type { DocumentState } from './editor/DocumentCodec'
import { resolveNodeDrivenStates } from './editor/DrivenValues'
import { useGraphEditor } from './editor/useGraphEditor'
import { usePlayback } from './editor/usePlayback'
import { useStudioShortcuts } from './editor/useStudioShortcuts'
import { useStudioView } from './editor/useStudioView'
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
} = useGraphEditor()

const hasMrtOutput = computed(() => graph.value.nodes.some(n => n.kind === 'mrtOutput'))
const hasVertexOutput = computed(() => graph.value.nodes.some(n => n.kind === 'vertexOutput'))
const hasAnyMaterialOutput = computed(() => graph.value.nodes.some(n => isMaterialOutputKind(n.kind)))
const presentOutputs = computed<readonly OutputKind[]>(() => {
  const order: OutputKind[] = ['output', 'materialOutput', 'mrtOutput']
  return order.filter(k => graph.value.nodes.some(n => n.kind === k))
})
const materialColorConnected = computed(() => {
  const activeKind = gpu.activeOutputKind.value
  if (!isMaterialOutputKind(activeKind)) return true
  const outNode = resolved.value.nodes.find(n => n.kind === activeKind)
  if (!outNode) return false
  return resolved.value.edges.some(e => e.to === outNode.id && e.input === 'color')
})

const pipelineShortBadge = computed(() => {
  const kind = gpu.activeOutputKind.value
  if (kind === 'mrtOutput') return '3D MRT'
  if (kind === 'materialOutput') return '3D PBR'
  return '2D 纹理'
})

const ENV_INTENSITY_STORAGE_KEY = 'starry.preview.envIntensity.v1'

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

const mode = ref<PreviewMode>(hasAnyMaterialOutput.value ? 'sphere' : 'plane')
const previewChannel = ref<PreviewChannel>('target0')
const envIntensity = ref<number>(loadInitialEnvIntensity())
const resolution = ref(1024)
const expanded = ref(false)
const leftCollapsed = ref(false)
const rightCollapsed = ref(false)
const galaxyActive = ref(false)
const inspectorTab = ref<'node' | 'material'>('node')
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

const hasTimeNode = computed(() =>
  graph.value.nodes.some(
    n =>
      Boolean(definitionOf(n.kind).animated) ||
      (n.kind === 'uniform' && isAnimatedBuiltinUniformId(String(n.params.refId ?? ''))),
  ),
)
const studioTimeActive = computed(() => view.value === 'studio' && hasTimeNode.value)
const { seconds, playing, play, seek, restart } = usePlayback(studioTimeActive)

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
// 仅在原地编辑参数（未触发整图对象重建）时执行增量参数同步，避免新增/删除节点同帧重复调用 setGraph + syncParams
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
watch(seconds, t => gpu.setSeconds(t), { immediate: true })

// 当激活终点由经典纹理切换为 PBR 材质（或切回）时，确保几何体模式合法且符合直觉
watch(
  () => gpu.activeOutputKind.value,
  nextKind => {
    if (isMaterialOutputKind(nextKind) && mode.value === 'plane') {
      mode.value = 'sphere'
    } else if (nextKind === 'output' && mode.value !== 'plane' && mode.value !== 'sphere') {
      mode.value = 'sphere'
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
  toastTimer = setTimeout(() => {
    toast.value = ''
  }, 2600)
}

function duplicateOutputToast(kind: Kind): string {
  if (kind === 'vertexOutput') return '当前节点图已有顶点输出'
  if (kind === 'mrtOutput') return '当前节点图已有 MRT 材质输出'
  if (kind === 'materialOutput') return '当前节点图已有常规材质输出'
  return '当前节点图已有纹理输出'
}

function add(kind: Kind, signature?: string): void {
  const added = addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, signature)
  mobile.value = 'graph'
  if (added) inspectorTab.value = 'node'
  notify(added ? '已添加' + nodeLabel({ kind, signature }) : duplicateOutputToast(kind))
}

function addAt(kind: Kind, x: number, y: number, signature?: string): void {
  const added = addNode(kind, { x, y }, true, signature)
  mobile.value = 'graph'
  if (added) {
    inspectorTab.value = 'node'
    library.value?.recordRecent(kind)
  }
  notify(added ? '已添加' + nodeLabel({ kind, signature }) : duplicateOutputToast(kind))
}

function spawnMaterialDefNode(kind: 'uniform' | 'attribute', refId: string): void {
  const def =
    kind === 'uniform'
      ? resolveUniformDef(refId, materialUniforms.value)
      : resolveAttributeDef(refId, materialAttributes.value)
  addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, undefined, refId)
  notify(`已添加 ${nodeLabel({ kind })} · ${def?.name ?? ''}`)
}

function handleCanvasSelect(id: string): void {
  select(id)
  if (id) inspectorTab.value = 'node'
}

function remove(): void {
  const { removed, keptOutput } = removeNode()
  if (removed === 0 && keptOutput) notify('节点图需要至少保留一个输出节点')
  else if (removed > 1) notify(`已删除 ${removed} 个节点`)
}

function resetCurrent(): void {
  resetParams()
  notify('已恢复节点默认参数')
}

function handleUploadAsset(nodeId: string, paramKey: string, record: TextureAssetRecord): void {
  uploadNodeAsset(nodeId, paramKey, record)
  notify(`已导入贴图「${record.name}」`)
}

function selectOutputTarget(kind: OutputKind): void {
  gpu.setPreferredOutput(kind)
  const target = graph.value.nodes.find(n => n.kind === kind)
  if (target) select(target.id)
}

function applyPreferredModeForGraph(g: DocumentState['graph']): void {
  const preferred: OutputKind = g.nodes.some(n => n.kind === 'mrtOutput')
    ? 'mrtOutput'
    : g.nodes.some(n => n.kind === 'materialOutput')
      ? 'materialOutput'
      : 'output'
  previewChannel.value = 'target0'
  gpu.setPreferredOutput(preferred)
  mode.value = isMaterialOutputKind(preferred) ? 'sphere' : 'plane'
}

function fitNewDocument(): void {
  restart()
  void nextTick(() => viewport.value?.fit())
}

function openShowcaseCase(id: ShowcaseId): void {
  const item = showcaseInfo(id)
  const nextGraph = showcaseGraph(id)
  replaceDocument({ name: item.title, preset: id, graph: nextGraph })
  applyPreferredModeForGraph(nextGraph)
  switchView('studio')
  fitNewDocument()
  notify(`已载入案例「${item.title}」，可撤销此操作`)
}

function importDocument(next: DocumentState): void {
  replaceDocument(next)
  applyPreferredModeForGraph(next.graph)
  fitNewDocument()
}

function createNewTextureDoc(): void {
  const nextGraph = defaultGraph()
  replaceDocument({ name: '新建程序化纹理', preset: 'amber', graph: nextGraph })
  applyPreferredModeForGraph(nextGraph)
  fitNewDocument()
  notify('已创建独立程序化纹理图，可撤销此操作')
}

function createNewMaterialDoc(): void {
  const nextGraph = defaultMaterialGraph()
  replaceDocument({ name: '新建常规 3D 材质', preset: 'damascus-steel', graph: nextGraph })
  applyPreferredModeForGraph(nextGraph)
  fitNewDocument()
  notify('已创建常规单目标材质输出节点图，可撤销此操作')
}

function createNewMrtMaterialDoc(): void {
  const nextGraph = defaultMrtMaterialGraph()
  replaceDocument({ name: '新建 MRT 物理材质', preset: 'molten-obsidian', graph: nextGraph })
  applyPreferredModeForGraph(nextGraph)
  fitNewDocument()
  notify('已创建多渲染目标 MRT 材质输出节点图，可撤销此操作')
}

function focusLibrary(): void {
  leftCollapsed.value = false
  mobile.value = 'library'
  library.value?.focusSearch()
}

async function exportPngAction(size: number): Promise<void> {
  const activeKind = gpu.activeOutputKind.value
  const bakeChannel: BakeChannel =
    activeKind === 'mrtOutput'
      ? previewChannel.value === 'quad'
        ? 'target0'
        : previewChannel.value
      : activeKind === 'materialOutput'
        ? 'target0'
        : 'surface'
  const suffix =
    activeKind === 'mrtOutput' && bakeChannel !== 'target0'
      ? `_${bakeChannel}.png`
      : '.png'
  await gpu.exportPNG(size, seconds.value, doc.value.name + suffix, bakeChannel)
}

async function exportMrtZipAction(size: number): Promise<void> {
  await gpu.exportMrtZip(size, seconds.value, doc.value.name)
}

function exportTslAction(): void {
  const out = gpu.outputNode()
  downloadTslModuleFile(resolved.value, out?.id, doc.value.name, envIntensity.value, {
    uniforms: doc.value.uniforms,
    attributes: doc.value.attributes,
  })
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
      <NodeLibrary ref="library" @add="add" />

      <section class="workspace">
        <WorkspaceHeader
          :left-collapsed="leftCollapsed"
          :right-collapsed="rightCollapsed"
          :has-vertex-output="hasVertexOutput"
          :compiling-count="compilingCount"
          :gpu-initializing="gpuStatus === 'initializing'"
          :node-count="graph.nodes.length"
          :edge-count="graph.edges.length"
          :selected-count="selectedIds.size"
          :galaxy-active="galaxyActive"
          :can-undo="canUndo"
          :can-redo="canRedo"
          @toggle-left="leftCollapsed = !leftCollapsed"
          @toggle-right="rightCollapsed = !rightCollapsed"
          @focus-library="focusLibrary"
          @toggle-galaxy="viewport?.toggleGalaxy()"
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
            @galaxy-change="galaxyActive = $event"
          />
        </div>
      </section>

      <aside class="inspector-panel">
        <MaterialPreviewPanel
          :mode="mode"
          :resolution="resolution"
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
          @update:mode="mode = $event"
          @update:resolution="resolution = $event"
          @update:expanded="expanded = $event"
          @update:channel="previewChannel = $event"
          @update:env-intensity="envIntensity = $event"
          @select-output="selectOutputTarget"
          @play="play"
          @seek="seek"
        />
        <div class="inspector-tabs" role="tablist" aria-label="右侧检查器面板切换">
          <button
            type="button"
            role="tab"
            :class="{ active: inspectorTab === 'node' }"
            :aria-selected="inspectorTab === 'node'"
            @click="inspectorTab = 'node'"
          >
            <Icon name="sliders" :size="13" />
            <span>节点检查器</span>
          </button>
          <button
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
          @edit="editNodeParam"
          @upload-asset="handleUploadAsset"
          @change-signature="setNodeSignature"
          @bind-material-def="bindNodeMaterialDef"
          @open-material-defs="inspectorTab = 'material'"
          @finish="endTransaction"
          @reset="resetCurrent"
          @remove="remove"
        />
        <MaterialDefsPanel
          v-else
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
      :resolution="resolution"
      :has-time-node="hasTimeNode"
      :gpu-status="gpuStatus"
      :has-mrt-output="hasMrtOutput"
      :export-png-action="exportPngAction"
      :export-mrt-zip-action="exportMrtZipAction"
      :export-tsl-action="exportTslAction"
      @update:resolution="resolution = $event"
      @rename="renameDocument"
      @import="importDocument"
      @new-texture="createNewTextureDoc"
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
.inspector-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 27px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 560;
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
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(8, 22, 32, 0.72);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font: 10px/15px var(--mono);
}
</style>
