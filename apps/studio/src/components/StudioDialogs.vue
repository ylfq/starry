<script setup lang="ts">
/**
 * 工作室多功能原生弹窗组件。
 * 统一承载「操作与快捷键帮助」「导出 PNG / JSON」「项目重命名与打开节点图」三种模式。
 */

import { nextTick, ref } from 'vue'
import type { GPUStatus } from '../gpu'
import { parseDocument, serializeDocument, type DocumentState } from '../editor/DocumentCodec'
import Icon from './Icon.vue'

/** 弹窗支持展示的功能模式。 */
export type DialogKind = 'help' | 'export' | 'document'

const props = defineProps<{
  doc: DocumentState
  resolution: number
  hasTimeNode: boolean
  gpuStatus: GPUStatus
  exportPngAction: (size: number) => Promise<void>
}>()

const emit = defineEmits<{
  'update:resolution': [size: number]
  rename: [name: string]
  import: [doc: DocumentState]
  notify: [message: string]
}>()

const dialog = ref<HTMLDialogElement>()
const upload = ref<HTMLInputElement>()
const modal = ref<DialogKind | ''>('')
const rename = ref('')
const busy = ref(false)

const resolutionChoices = [256, 512, 1024, 2048] as const

const tips: readonly [string, string][] = [
  ['搜索节点', '/'],
  ['平移画布', '中键拖动 / 空格 + 拖动'],
  ['框选节点', '左键拖动（Shift 加选）'],
  ['全选节点', 'Ctrl A'],
  ['缩放画布', '滚轮'],
  ['适应画布', 'F'],
  ['删除选中节点', 'Delete'],
  ['撤销 / 重做', 'Ctrl Z / Ctrl Shift Z'],
]

async function open(type: DialogKind): Promise<void> {
  if (type === 'document') rename.value = props.doc.name
  modal.value = type
  await nextTick()
  dialog.value?.showModal()
}

function close(): void {
  dialog.value?.close()
  modal.value = ''
}

function isOpen(): boolean {
  return modal.value !== ''
}

function saveName(): void {
  const name = rename.value.trim()
  if (!name) return
  emit('rename', name)
  close()
}

function onResolutionChange(event: Event): void {
  const select = event.currentTarget
  if (select instanceof HTMLSelectElement) {
    emit('update:resolution', Number(select.value))
  }
}

async function handleExportPNG(): Promise<void> {
  if (busy.value || props.gpuStatus !== 'ready') return
  busy.value = true
  try {
    await props.exportPngAction(props.resolution)
    close()
    emit('notify', 'PNG 纹理已导出')
  } catch {
    emit('notify', '无法导出纹理，请重试')
  } finally {
    busy.value = false
  }
}

function handleExportJSON(): void {
  const file = new Blob([serializeDocument(props.doc)], { type: 'application/json' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = props.doc.name + '.starry.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
  close()
  emit('notify', '节点图已导出')
}

async function handleImportJSON(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (!file) return
  try {
    if (file.size > 2_000_000) throw new Error('节点图文件过大')
    const next = parseDocument(await file.text())
    next.name = next.name.slice(0, 60)
    emit('import', next)
    close()
    emit('notify', '已打开节点图')
  } catch {
    emit('notify', '无法读取文件，请选择有效的繁星（Starry）节点图 JSON')
  } finally {
    input.value = ''
  }
}

defineExpose({ open, isOpen })
</script>

<template>
  <dialog
    ref="dialog"
    class="dialog"
    @cancel="modal = ''"
    @close="modal = ''"
    @click="$event.target === dialog && close()"
  >
    <div v-if="modal" class="dialog-inner">
      <header>
        <div>
          <div class="eyebrow mint">STARRY STUDIO</div>
          <h2>
            {{ modal === 'help' ? '操作与快捷键' : modal === 'export' ? '导出纹理与节点图' : '项目设置' }}
          </h2>
        </div>
        <button class="icon-button" aria-label="关闭" @click="close">
          <Icon name="close" :size="18" />
        </button>
      </header>
      <template v-if="modal === 'help'">
        <p>
          从左侧点击或直接拖拽节点到画布即可创建节点，拖动标题调整位置。点击标题上的眼睛可切换独立预览。参数可在节点上编辑，也可由连线驱动。悬停端口或通过
          Tab 聚焦可查看数据类型。
        </p>
        <div v-for="t in tips" :key="t[0]" class="shortcut">
          <span>{{ t[0] }}</span>
          <kbd>{{ t[1] }}</kbd>
        </div>
      </template>
      <template v-else-if="modal === 'export'">
        <p>导出当前输出节点的平面纹理，或保存可继续编辑的节点图。</p>
        <label class="dialog-resolution">
          纹理尺寸
          <select :value="resolution" @change="onResolutionChange">
            <option v-for="s in resolutionChoices" :key="s" :value="s">{{ s }} × {{ s }}</option>
          </select>
        </label>
        <button class="dialog-choice" :disabled="busy || gpuStatus !== 'ready'" @click="handleExportPNG">
          <Icon name="image" />
          <span>
            <strong>{{ busy ? '正在生成 PNG…' : '导出 PNG 纹理' }}</strong>
            <small>{{ hasTimeNode ? '按下导出时保存当前动画帧' : '按所选分辨率保存图像' }}</small>
          </span>
          <Icon name="export" :size="16" />
        </button>
        <button class="dialog-choice" @click="handleExportJSON">
          <Icon name="json" />
          <span>
            <strong>导出节点图</strong>
            <small>包含连接与参数的 JSON 项目文件</small>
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
      </template>
    </div>
  </dialog>
  <input ref="upload" hidden type="file" accept=".json,application/json" @change="handleImportJSON" />
</template>
