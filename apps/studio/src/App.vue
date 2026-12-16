<script setup lang="ts">
/**
 * 繁星（Starry）应用根外壳组件。
 * 负责协调节点图编辑器、共享 WebGPU 服务、全局时钟、3D 预览环境/单通道检视、快捷键以及各子面板通信。
 */

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  defaultGraph,
  defaultMaterialGraph,
  defaultMrtMaterialGraph,
  definitionOf,
  inputsOf,
  isAnimatedBuiltinUniformId,
  isMaterialOutputKind,
  nodeLabel,
  outputsOf,
  resolveAttributeDef,
  resolveUniformDef,
  type Kind,
  type OutputKind,
  type PortType,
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
import { portTypes } from './editor/PortTypes'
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

const mat = computed(() => showcaseInfo(doc.value.preset))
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
watch(
  () => resolved.value.nodes.map(node => [node.params, node.previewShape]),
  () => gpu.syncParams(resolved.value),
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

/** 汇总当前画布中出现过的所有端口类型图例。 */
const legend = computed(() => {
  const used = new Set<PortType>()
  for (const node of resolved.value.nodes) {
    for (const output of outputsOf(node)) used.add(output.type)
    for (const input of inputsOf(node)) used.add(input.type)
  }
  return (Object.keys(portTypes) as PortType[]).filter(type => used.has(type)).map(type => portTypes[type])
})

/** 计算右侧属性栏中当前选中节点的所有连线驱动参数实时状态。 */
const drivenStates = computed(() =>
  resolveNodeDrivenStates(
    resolved.value,
    current.value,
    gpu.readoutKernel.portValues.value,
    gpu.spatialNodes.value,
  ),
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
  if (added) inspectorTab.value = 'node'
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

function openMaterialDefsFromCanvas(): void {
  inspectorTab.value = 'material'
  mobile.value = 'inspector'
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
  onFit: () => viewport.value?.fit(),
  onOpenHelp: () => dialogs.value?.open('help'),
})

onBeforeUnmount(() => clearTimeout(toastTimer))
</script>

<template>
  <div class="studio">
    <StudioTopbar
      :view="view"
      :mobile="mobile"
      :doc-name="doc.name"
      :save-status="saveStatus"
      :showcase-count="showcaseCases.length"
      @switch-view="switchView"
      @update:mobile="mobile = $event"
      @open-dialog="dialogs?.open($event)"
    />

    <ShowcaseGallery v-if="view === 'showcase'" :active-preset="doc.preset" @open="openShowcaseCase" />

    <main v-else class="workbench" :data-mobile="mobile">
      <NodeLibrary ref="library" @add="add" @help="dialogs?.open('help')" />
      <section class="workspace">
        <header class="workspace-head">
          <div class="canvas-heading">
            <div class="eyebrow mint">
              <span class="eyebrow-line" />
              GRAPH EDITOR
            </div>
            <div class="canvas-heading-line">
              <h1>节点画布</h1>
              <ul class="port-legend" aria-label="端口与连线类型图例">
                <li
                  v-for="type in legend.slice(0, 3)"
                  :key="type.shader"
                  :style="{ '--type-color': type.color }"
                  :title="type.name + ' · ' + type.shader"
                >
                  <i aria-hidden="true" />
                  <span>{{ type.shader }}</span>
                </li>
                <li
                  v-if="legend.length > 3"
                  :title="legend.slice(3).map(t => t.shader).join(', ')"
                >
                  +{{ legend.length - 3 }}
                </li>
              </ul>
            </div>
          </div>
          <div class="workspace-tools">
            <span class="graph-count">
              {{ graph.nodes.length }} 节点
              <i>·</i>
              {{ graph.edges.length }} 连接
            </span>
            <span class="separator" />
            <button
              class="icon-button"
              title="撤销 (Ctrl+Z)"
              aria-label="撤销"
              :disabled="!canUndo"
              @click="undo"
            >
              <Icon name="undo" :size="16" />
            </button>
            <button
              class="icon-button"
              title="重做 (Ctrl+Shift+Z)"
              aria-label="重做"
              :disabled="!canRedo"
              @click="redo"
            >
              <Icon name="redo" :size="16" />
            </button>
          </div>
        </header>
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
            @open-material-defs="openMaterialDefsFromCanvas"
          />
        </div>
      </section>

      <aside class="inspector-panel">
        <MaterialPreviewPanel
          :mode="mode"
          :resolution="resolution"
          :expanded="expanded"
          :code="mat.code"
          :en-title="mat.en"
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
            <span>节点属性</span>
          </button>
          <button
            type="button"
            role="tab"
            :class="{ active: inspectorTab === 'material' }"
            :aria-selected="inspectorTab === 'material'"
            @click="inspectorTab = 'material'"
          >
            <Icon name="layers" :size="13" />
            <span>材质配置</span>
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

    <footer class="statusbar">
      <span class="status-caption">
        <span class="status-dot" :class="{ warning: gpuStatus !== 'ready' }" />
        {{ statusLabel }}
      </span>
      <i />
      <span>
        <Icon name="cpu" :size="12" />
        WebGPU
      </span>
      <span class="right-status">
        <span class="status-foot-code">THREE.JS / TSL / WGSL</span>
        <i />
        <span>
          {{
            gpu.activeOutputKind.value === 'mrtOutput'
              ? '3D MRT 材质模式'
              : gpu.activeOutputKind.value === 'materialOutput'
                ? '3D 常规材质模式'
                : '程序化纹理模式'
          }}
        </span>
      </span>
    </footer>

    <GpuRecoveryOverlay
      v-if="showRecoveryOverlay"
      :status="gpuStatus"
      :status-label="statusLabel"
      @retry="gpu.ctx.retry()"
    />

    <div v-if="toast" class="toast" role="status">
      <Icon name="activity" :size="16" />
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
.status-dot.warning {
  background: #e7c28e;
}
.inspector-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 8px 18px 0;
  border-top: 1px solid var(--border);
}
.inspector-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 29px;
  border-radius: 5px;
  background: #171b1c;
  border: 1px solid #2b3132;
  color: #96a19b;
  font-size: 12px;
  font-weight: 550;
}
.inspector-tabs button:hover {
  color: #dce6e0;
  background: #1d2324;
}
.inspector-tabs button.active {
  background: #22352c;
  border-color: #46725d;
  color: #dff8ea;
}
.tab-badge {
  padding: 0 5px;
  border-radius: 999px;
  background: #15241d;
  border: 1px solid #3c6753;
  color: #9fe8c5;
  font: 10px/16px var(--mono);
}
</style>
