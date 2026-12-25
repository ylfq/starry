<script setup lang="ts">
/**
 * 工作室多功能原生弹窗组件。
 * 统一承载「操作与快捷键帮助」「导出 PNG / MRT 贴图包 / Three.js TSL 代码 / JSON 项目」
 * 与「项目设置（重命名、打开 JSON、新建着色器或自定义聚合节点模板）」三种模式。
 */

import { nextTick, ref } from 'vue'
import {
  formatVersionLabel,
  parseDocumentDetailed,
  serializeDocumentWithAssets,
} from '../../editor/document/DocumentCodec'
import { MAX_IMPORT_FILE_BYTES } from '../../editor/document/DocumentLimits'
import {
  DEFAULT_TONE_MAPPING,
  isToneMappingMode,
  TONE_MAPPING_MODES,
  type ToneMappingMode,
} from '../../gpu/types'
import { isFixedPreviewResolution, PREVIEW_RESOLUTIONS } from '../../editor/preview/PreviewShapes'
import { useEditorContext, type DialogKind } from '../../editor/state/editorContext'
import { downloadTextFile } from '../../utils/download'
import Icon from '../common/Icon.vue'
import StudioSelect, { type StudioSelectOption } from '../common/StudioSelect.vue'
import McpDialogContent from './McpDialogContent.vue'
import ProjectBrowserContent from './ProjectBrowserContent.vue'

export type { DialogKind }

const { editor, shell, preview, actions } = useEditorContext()

const dialog = ref<HTMLDialogElement>()
const upload = ref<HTMLInputElement>()
const modal = ref<DialogKind | ''>('')
const rename = ref('')
const exportToneMapping = ref<ToneMappingMode>(DEFAULT_TONE_MAPPING)
const busyTask = ref<'png' | 'zip' | ''>('')
const dialogError = ref('')

const tips: readonly [string, string][] = [
  ['检索并添加节点', '/ 或 A'],
  ['平移画布', '中键拖动 / 空格 + 拖动'],
  ['框选节点', '左键拖动（Shift 加选）'],
  ['全选节点', 'Ctrl + A'],
  ['用框架注释包住选中节点', 'Ctrl + G'],
  ['在连线上插入中继点', 'Alt + 单击连线'],
  ['缩放画布 / 3D 视窗', '滚轮'],
  ['适应画布视图', 'F'],
  ['切换星图', 'G'],
  ['从星图定位节点', '双击星点'],
  ['折叠左 / 右侧边栏', '[ / ]'],
  ['删除节点 / 溶解中继点 / 删框架', 'Delete（Shift+Delete 彻底删中继）'],
  ['撤销 / 重做', 'Ctrl + Z / Ctrl + Shift + Z'],
]

// ==================== 模态框生命周期与新建/重命名指令 ====================

async function open(type: DialogKind): Promise<void> {
  if (type === 'document') rename.value = editor.doc.value.name
  if (type === 'export') exportToneMapping.value = preview.toneMapping.value
  dialogError.value = ''
  modal.value = type
  await nextTick()
  dialog.value?.showModal()
}

function close(): void {
  dialogError.value = ''
  dialog.value?.close()
  modal.value = ''
}

function isOpen(): boolean {
  return modal.value !== ''
}

function saveName(): void {
  const name = rename.value.trim()
  if (!name) return
  editor.renameDocument(name)
  close()
}

function createNewAggregate(): void {
  actions.createNewAggregateDoc()
  close()
}

function createNewMaterial(): void {
  actions.createNewMaterialDoc()
  close()
}

function createNewMrtMaterial(): void {
  actions.createNewMrtMaterialDoc()
  close()
}

const exportResolutionOptions: readonly StudioSelectOption[] = PREVIEW_RESOLUTIONS.map(s => ({
  value: String(s),
  label: `${s} × ${s}`,
  badge: 'px',
}))

const exportToneMappingOptions: readonly StudioSelectOption[] = TONE_MAPPING_MODES.map(item => ({
  value: item.id,
  label: item.label,
  description: item.description,
}))

function onResolutionChange(nextValue: string): void {
  const parsed = Number(nextValue)
  if (isFixedPreviewResolution(parsed)) {
    preview.exportResolution.value = parsed
  }
}

function onExportToneMappingChange(nextValue: string): void {
  if (isToneMappingMode(nextValue)) {
    exportToneMapping.value = nextValue
  }
}

// ==================== PNG / MRT ZIP / TSL / JSON 导入导出 ====================

async function handleExportPNG(): Promise<void> {
  if (busyTask.value || shell.gpuStatus.value !== 'ready') return
  dialogError.value = ''
  busyTask.value = 'png'
  try {
    await actions.exportPng(preview.exportResolution.value, exportToneMapping.value)
    close()
    shell.notify('PNG 图像已导出')
  } catch {
    dialogError.value = '无法导出纹理，请重试'
  } finally {
    busyTask.value = ''
  }
}

async function handleExportMrtZip(): Promise<void> {
  if (busyTask.value || shell.gpuStatus.value !== 'ready') return
  dialogError.value = ''
  busyTask.value = 'zip'
  try {
    await actions.exportMrtZip(preview.exportResolution.value, exportToneMapping.value)
    close()
    shell.notify('MRT 多目标贴图包 (.zip) 已单遍烘焙导出')
  } catch {
    dialogError.value = '无法烘焙 MRT 贴图包，请确认图中存在 MRT 材质输出节点'
  } finally {
    busyTask.value = ''
  }
}

function handleExportTSL(): void {
  dialogError.value = ''
  try {
    actions.exportTsl()
    close()
    shell.notify('原生 Three.js TSL 代码模块已导出')
  } catch {
    dialogError.value = '无法生成 TSL 代码，请检查节点连接'
  }
}

async function handleExportJSON(): Promise<void> {
  dialogError.value = ''
  try {
    const jsonText = await serializeDocumentWithAssets(editor.doc.value)
    downloadTextFile(jsonText, `${editor.doc.value.name}.starry.json`, 'application/json')
    close()
    shell.notify('节点图项目已导出')
  } catch {
    dialogError.value = '导出项目文件失败，请重试'
  }
}

async function handleImportJSON(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (!file) return
  dialogError.value = ''
  try {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      dialogError.value = '节点图文件过大（超过 16 MB 上限），已拒绝加载'
      return
    }
    const result = parseDocumentDetailed(await file.text())
    if (!result.ok) {
      dialogError.value = result.error
      return
    }
    const next = result.document
    next.name = next.name.slice(0, 60)
    actions.importDocument(next)
    close()
    if (result.conversion.versionIncompatible) {
      const src = formatVersionLabel(result.conversion.sourceVersion)
      shell.notify(
        `已自动将版本标记更新（${src} → v${result.conversion.targetVersion}）并通过全部节点检查`,
      )
    } else if (result.conversion.converted) {
      shell.notify('已自动补齐新版本默认参数并通过全部节点检查，节点图已打开')
    } else {
      shell.notify('已打开节点图项目')
    }
  } catch {
    dialogError.value = '无法读取文件，请选择有效的繁星（Starry）节点图 JSON'
  } finally {
    input.value = ''
  }
}

defineExpose({ open, isOpen })
</script>

<template>
  <dialog
    ref="dialog"
    class="studio-dialog dialog"
    :class="{ 'dialog-wide': modal === 'mcp', 'dialog-projects': modal === 'projects' }"
    @cancel="
      dialogError = '';
      modal = ''
    "
    @close="
      dialogError = '';
      modal = ''
    "
    @click="$event.target === dialog && close()"
  >
    <div v-if="modal" class="dialog-inner">
      <header>
        <h2>
          {{
            modal === 'help'
              ? '操作与快捷键'
              : modal === 'mcp'
                ? 'MCP 本地桥接与接入配置'
                : modal === 'projects'
                  ? '项目浏览器'
                  : modal === 'export'
                    ? editor.activeMode.value === 'aggregate'
                      ? '导出自定义节点与 TSL 函数'
                      : '导出着色器、图像与代码'
                    : '项目设置'
          }}
        </h2>
        <button class="icon-button" aria-label="关闭" @click="close">
          <Icon name="close" :size="18" />
        </button>
      </header>
      <p v-if="dialogError" class="dialog-error" role="alert">
        {{ dialogError }}
      </p>
      <template v-if="modal === 'help'">
        <p>
          从左侧点击或直接拖拽节点到画布即可创建节点。工作台统一支持「3D 着色器编辑（常规材质输出 / MRT 多目标输出）」与「自定义节点（纯运算可复用子图）」，双击画布中的自定义节点卡片即可进入编辑内部算法。
        </p>
        <div v-for="t in tips" :key="t[0]" class="shortcut">
          <span>{{ t[0] }}</span>
          <kbd>{{ t[1] }}</kbd>
        </div>
      </template>

      <McpDialogContent v-else-if="modal === 'mcp'" />

      <ProjectBrowserContent v-else-if="modal === 'projects'" @close="close" />

      <template v-else-if="modal === 'export'">
        <p>
          {{
            editor.activeMode.value === 'aggregate'
              ? '导出当前自定义节点的独立预览 PNG、纯函数 Three.js TSL 模块或可复用 JSON 文件。'
              : '按所选分辨率烘焙图像或多渲染目标（MRT）贴图包，导出零损耗 Three.js WebGPU TSL 代码，或保存项目文件。'
          }}
        </p>
        <div class="dialog-resolution">
          <span>烘焙尺寸</span>
          <StudioSelect
            class="dialog-resolution-select"
            :model-value="String(preview.exportResolution.value)"
            :options="exportResolutionOptions"
            aria-label="烘焙尺寸"
            align="right"
            :menu-min-width="136"
            mono
            @change="onResolutionChange"
          />
        </div>

        <div v-if="editor.activeMode.value === 'shader'" class="dialog-resolution">
          <span>色调映射（sRGB 通道）</span>
          <StudioSelect
            class="dialog-resolution-select"
            :model-value="exportToneMapping"
            :options="exportToneMappingOptions"
            aria-label="导出色调映射"
            align="right"
            :menu-min-width="236"
            @change="onExportToneMappingChange"
          />
        </div>

        <button
          v-if="editor.activeMode.value === 'shader' && shell.hasMrtOutput.value"
          class="dialog-choice"
          :disabled="!!busyTask || shell.gpuStatus.value !== 'ready'"
          @click="handleExportMrtZip"
        >
          <Icon name="layers" />
          <span>
            <strong>{{ busyTask === 'zip' ? '正在单遍烘焙 MRT 贴图包…' : '导出 MRT 多目标贴图包 (.zip)' }}</strong>
            <small>WebGPU 单遍多附件同时烘焙 Target 0 主颜色与全部已连接 MRT 附件及清单</small>
          </span>
          <Icon name="export" :size="16" />
        </button>

        <button class="dialog-choice" :disabled="!!busyTask || shell.gpuStatus.value !== 'ready'" @click="handleExportPNG">
          <Icon name="image" />
          <span>
            <strong>{{ busyTask === 'png' ? '正在生成 PNG…' : '导出单张 PNG 图像' }}</strong>
            <small>{{ preview.hasTimeNode.value ? '保存当前动画时刻的平面/通道纹理' : '按所选分辨率导出当前激活输出或检视通道' }}</small>
          </span>
          <Icon name="export" :size="16" />
        </button>

        <button class="dialog-choice" @click="handleExportTSL">
          <Icon name="code" />
          <span>
            <strong>{{ editor.activeMode.value === 'aggregate' ? '导出自定义节点 TSL 函数 (.ts)' : '导出 Three.js TSL 代码 (.ts)' }}</strong>
            <small>
              {{
                editor.activeMode.value === 'aggregate'
                  ? '生成无外部依赖的纯函数 TSL 子图模块，可直接导入任意 Three.js WebGPU 项目调用'
                  : '生成自包含 WebGPU NodeMaterial 模块（内联全部自定义节点、保留三维坐标、动画与顶点置换）'
              }}
            </small>
          </span>
          <Icon name="export" :size="16" />
        </button>

        <button class="dialog-choice" @click="handleExportJSON">
          <Icon name="json" />
          <span>
            <strong>导出节点图项目 (.starry.json)</strong>
            <small>包含完整节点拓扑、参数及内嵌贴图的 JSON 项目存档</small>
          </span>
          <Icon name="export" :size="16" />
        </button>
      </template>

      <template v-else>
        <label class="rename-label">
          项目名称
          <input v-model="rename" maxlength="60" @keydown.enter="saveName" />
        </label>
        <div class="document-controls">
          <button @click="upload?.click()">
            <Icon name="folder" :size="15" />
            打开节点图
          </button>
          <button class="primary" :disabled="!rename.trim()" @click="saveName">保存名称</button>
        </div>

        <div class="template-divider">新建独立项目（保留原项目，支持 Ctrl+Z 撤销返回）</div>
        <div class="template-list">
          <button type="button" class="dialog-choice compact" @click="createNewMaterial">
            <Icon name="materialOutput" />
            <span>
              <strong>新建常规 3D 着色器</strong>
              <small>单颜色材质输出 · 通用兼容普通渲染器与离屏 RenderTarget</small>
            </span>
          </button>
          <button type="button" class="dialog-choice compact" @click="createNewMrtMaterial">
            <Icon name="mrtOutput" />
            <span>
              <strong>新建 MRT 物理着色器</strong>
              <small>多渲染目标 G-Buffer · 支持同时输出附加数据通道</small>
            </span>
          </button>
          <button type="button" class="dialog-choice compact" @click="createNewAggregate">
            <Icon name="aggregate" />
            <span>
              <strong>新建自定义节点</strong>
              <small>纯运算可复用子图 · 专属自定义输入 / 输出端口，无着色器外部依赖</small>
            </span>
          </button>
        </div>
      </template>
    </div>
  </dialog>
  <input ref="upload" hidden type="file" accept=".json,application/json" @change="handleImportJSON" />
</template>

<style scoped>
.dialog-wide {
  width: min(540px, calc(100vw - 28px));
}
.dialog-projects {
  width: min(680px, calc(100vw - 28px));
}
.template-divider {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-2);
}
.template-list {
  display: grid;
  gap: 8px;
  margin-top: 8px;
}
.dialog-choice.compact {
  margin-top: 0;
  padding: 9px 11px;
}
.dialog-error {
  margin: 0 0 12px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(248, 113, 113, 0.36);
  background: rgba(127, 29, 29, 0.24);
  color: #fecaca;
  font-size: 12px;
  line-height: 1.55;
  word-break: break-word;
}
</style>
