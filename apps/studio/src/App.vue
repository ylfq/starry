<script setup lang="ts">
/**
 * 繁星（Starry）应用根外壳组件。
 * 负责协调节点图编辑器、共享 WebGPU 服务、全局时钟、顶层视图切换、快捷键以及各子面板通信。
 */

import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { definitionOf, inputsOf, nodeLabel, outputsOf, type Kind, type PortType } from './graph'
import { gpuServiceKey, type PreviewMode } from './gpu'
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
} = useGraphEditor()

const mode = ref<PreviewMode>('plane')
const resolution = ref(1024)
const expanded = ref(false)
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
const hasTimeNode = computed(() => graph.value.nodes.some(n => definitionOf(n.kind).animated))
const studioTimeActive = computed(() => view.value === 'studio' && hasTimeNode.value)
const { seconds, playing, play, seek, restart } = usePlayback(studioTimeActive)

// 将节点图、参数变动、选中态与动画时间同步到全局 WebGPU 调度器
watch(resolved, next => gpu.setGraph(next), { immediate: true })
watch(
  () => resolved.value.nodes.map(node => node.params),
  () => gpu.syncParams(resolved.value),
  { deep: true },
)
watch(selected, id => gpu.setSelected(id), { immediate: true })
watch(seconds, t => gpu.setSeconds(t), { immediate: true })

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

function add(kind: Kind, signature?: string): void {
  const added = addNode(kind, viewport.value?.centerPoint() ?? { x: 220, y: 160 }, false, signature)
  mobile.value = 'graph'
  notify(added ? '已添加' + nodeLabel({ kind, signature }) : '当前节点图已有纹理输出')
}

function addAt(kind: Kind, x: number, y: number, signature?: string): void {
  const added = addNode(kind, { x, y }, true, signature)
  mobile.value = 'graph'
  notify(added ? '已添加' + nodeLabel({ kind, signature }) : '当前节点图已有纹理输出')
}

function remove(): void {
  const { removed, keptOutput } = removeNode()
  if (removed === 0 && keptOutput) notify('节点图需要保留一个输出节点')
  else if (removed > 1) notify(`已删除 ${removed} 个节点`)
}

function resetCurrent(): void {
  resetParams()
  notify('已恢复节点默认参数')
}

function fitNewDocument(): void {
  restart()
  void nextTick(() => viewport.value?.fit())
}

function openShowcaseCase(id: ShowcaseId): void {
  const item = showcaseInfo(id)
  replaceDocument({ name: item.title, preset: id, graph: showcaseGraph(id) })
  switchView('studio')
  fitNewDocument()
  notify(`已载入案例「${item.title}」，可撤销此操作`)
}

function importDocument(next: DocumentState): void {
  replaceDocument(next, next.graph.nodes[0]?.id)
  fitNewDocument()
}

function focusLibrary(): void {
  mobile.value = 'library'
  library.value?.focusSearch()
}

async function exportPngAction(size: number): Promise<void> {
  await gpu.exportPNG(size, seconds.value, doc.value.name + '.png')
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
            @select="select"
            @select-many="selectMany"
            @move="move"
            @move-many="moveMany"
            @disconnect="disconnect"
            @add="focusLibrary"
            @drop-node="addAt"
            @toggle-preview="togglePreview"
            @edit-param="editNodeParam"
            @finish-edit="endTransaction"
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
          @update:mode="mode = $event"
          @update:resolution="resolution = $event"
          @update:expanded="expanded = $event"
          @play="play"
          @seek="seek"
        />
        <NodeInspector
          :current="current"
          :selected-count="selectedIds.size"
          :driven-inputs="drivenInputs"
          :driven-states="drivenStates"
          :compatible-signatures="compatibleNodeSignatures"
          @edit="editNodeParam"
          @change-signature="setNodeSignature"
          @finish="endTransaction"
          @reset="resetCurrent"
          @remove="remove"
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
        <span>本地工作区</span>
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
      :export-png-action="exportPngAction"
      @update:resolution="resolution = $event"
      @rename="renameDocument"
      @import="importDocument"
      @notify="notify"
    />
  </div>
</template>

<style scoped>
.status-dot.warning {
  background: #e7c28e;
}
</style>
