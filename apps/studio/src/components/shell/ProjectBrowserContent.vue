<script setup lang="ts">
/**
 * 多项目工作区浏览器弹窗内容组件。
 * 统一列出本地 IndexedDB 中的着色器、自定义节点与 3D 场景项目，支持搜索、按类型筛选、
 * 新建（常规/MRT/自定义节点/场景）、打开、重命名、复制、删除（含场景引用二次确认）与 JSON 导入导出。
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  formatVersionLabel,
  parseDocumentDetailed,
  serializeDocumentWithAssets,
} from '../../editor/document/DocumentCodec'
import { MAX_IMPORT_FILE_BYTES } from '../../editor/document/DocumentLimits'
import {
  deleteProjectRecord,
  duplicateProjectRecord,
  findScenesReferencingProject,
  getProjectRecord,
  listProjectSummaries,
  renameProjectRecord,
  subscribeProjectChanges,
  type ProjectKind,
  type ProjectSummary,
} from '../../editor/document/ProjectStore'
import { useEditorContext } from '../../editor/state/editorContext'
import { exportSceneArchiveZip } from '../../editor/scene/SceneArchive'
import { parseSceneDocument } from '../../editor/scene/SceneValidator'
import { downloadTextFile } from '../../utils/download'
import Icon from '../common/Icon.vue'

const emit = defineEmits<{
  close: []
}>()

const { editor, scene, shell, actions } = useEditorContext()

const projects = ref<ProjectSummary[]>([])
const loading = ref(true)
const searchQuery = ref('')
const kindFilter = ref<'all' | ProjectKind>('all')
const errorMessage = ref('')
const importInput = ref<HTMLInputElement>()

const renamingId = ref<string | null>(null)
const renameDraft = ref('')

const pendingDelete = ref<{
  readonly project: ProjectSummary
  readonly referencingScenes: readonly ProjectSummary[]
} | null>(null)

const thumbUrls = new Map<string, string>()
const thumbUrlMap = ref<Record<string, string>>({})

let unsub: (() => void) | null = null

function syncThumbUrls(list: readonly ProjectSummary[]): void {
  const validIds = new Set(list.map(p => p.id))
  for (const [id, url] of thumbUrls) {
    if (!validIds.has(id)) {
      URL.revokeObjectURL(url)
      thumbUrls.delete(id)
    }
  }
  const next: Record<string, string> = {}
  for (const item of list) {
    if (item.thumbnail) {
      let url = thumbUrls.get(item.id)
      if (!url) {
        url = URL.createObjectURL(item.thumbnail)
        thumbUrls.set(item.id, url)
      }
      next[item.id] = url
    }
  }
  thumbUrlMap.value = next
}

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const list = await listProjectSummaries()
    projects.value = list
    syncThumbUrls(list)
  } finally {
    loading.value = false
  }
}

const counts = computed(() => {
  let shader = 0
  let aggregate = 0
  let scene = 0
  for (const p of projects.value) {
    if (p.kind === 'shader') shader++
    else if (p.kind === 'aggregate') aggregate++
    else if (p.kind === 'scene') scene++
  }
  return { all: projects.value.length, shader, aggregate, scene }
})

const filteredProjects = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return projects.value.filter(p => {
    if (kindFilter.value !== 'all' && p.kind !== kindFilter.value) return false
    if (q && !p.name.toLowerCase().includes(q)) return false
    return true
  })
})

function kindLabel(kind: ProjectKind): string {
  if (kind === 'scene') return '场景'
  if (kind === 'aggregate') return '自定义节点'
  return '着色器'
}

function kindIcon(kind: ProjectKind): string {
  if (kind === 'scene') return 'scene'
  if (kind === 'aggregate') return 'aggregate'
  return 'materialOutput'
}

function formatUpdatedAt(ts: number): string {
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

async function handleOpen(project: ProjectSummary): Promise<void> {
  errorMessage.value = ''
  await actions.openProjectById(project.id, project.kind)
  emit('close')
}

function startRename(project: ProjectSummary): void {
  renamingId.value = project.id
  renameDraft.value = project.name
}

async function commitRename(project: ProjectSummary): Promise<void> {
  if (renamingId.value !== project.id) return
  const next = renameDraft.value.trim().slice(0, 60)
  renamingId.value = null
  if (!next || next === project.name) return
  await renameProjectRecord(project.id, next)
  shell.notify(`已重命名为「${next}」`)
}

async function handleDuplicate(project: ProjectSummary): Promise<void> {
  errorMessage.value = ''
  const copy = await duplicateProjectRecord(project.id)
  if (copy) shell.notify(`已复制项目「${copy.name}」`)
}

async function handleExport(project: ProjectSummary): Promise<void> {
  errorMessage.value = ''
  const rec = await getProjectRecord(project.id)
  if (!rec) return
  try {
    if (rec.kind === 'scene') {
      const parsedScene = parseSceneDocument(rec.payload)
      if (!parsedScene.ok) {
        errorMessage.value = parsedScene.error
        return
      }
      const stats = await exportSceneArchiveZip(parsedScene.scene)
      shell.notify(
        `已打包导出「${rec.name}.starry-scene.zip」（${stats.exportedModels} 模型 · ${stats.exportedShaders} 着色器）`,
      )
      return
    }
    const parsed = parseDocumentDetailed(rec.payload)
    if (!parsed.ok) {
      errorMessage.value = parsed.error
      return
    }
    const jsonText = await serializeDocumentWithAssets(parsed.document)
    downloadTextFile(jsonText, `${rec.name}.starry.json`, 'application/json')
    shell.notify(`已导出项目「${rec.name}」`)
  } catch {
    errorMessage.value = '导出项目失败，请重试'
  }
}

async function requestDelete(project: ProjectSummary): Promise<void> {
  errorMessage.value = ''
  const referencingScenes =
    project.kind === 'shader' ? await findScenesReferencingProject(project.id) : []
  pendingDelete.value = { project, referencingScenes }
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value
  if (!target) return
  pendingDelete.value = null
  await deleteProjectRecord(target.project.id)
  shell.notify(`已删除项目「${target.project.name}」`)
}

function handleCreateMaterial(): void {
  actions.createNewMaterialDoc()
  emit('close')
}

function handleCreateMrt(): void {
  actions.createNewMrtMaterialDoc()
  emit('close')
}

function handleCreateAggregate(): void {
  actions.createNewAggregateDoc()
  emit('close')
}

async function handleCreateScene(): Promise<void> {
  await actions.createNewSceneProject()
  emit('close')
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (!file) return
  errorMessage.value = ''
  try {
    if (file.name.toLowerCase().endsWith('.zip')) {
      const ok = await scene.importSceneZip(file)
      if (ok) {
        shell.switchView('scene')
        emit('close')
      }
      return
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      errorMessage.value = '节点图文件过大（超过 16 MB 上限），已拒绝加载'
      return
    }
    const result = parseDocumentDetailed(await file.text())
    if (!result.ok) {
      errorMessage.value = result.error
      return
    }
    const next = result.document
    next.name = next.name.slice(0, 60)
    actions.importDocument(next)
    emit('close')
    if (result.conversion.versionIncompatible) {
      const src = formatVersionLabel(result.conversion.sourceVersion)
      shell.notify(`已新建并导入项目（${src} → v${result.conversion.targetVersion}）`)
    } else {
      shell.notify(`已新建并导入项目「${next.name}」`)
    }
  } catch {
    errorMessage.value = '无法读取文件，请选择有效的繁星（Starry）项目 JSON'
  } finally {
    input.value = ''
  }
}

onMounted(() => {
  void refresh()
  unsub = subscribeProjectChanges(() => {
    void refresh()
  })
})

onBeforeUnmount(() => {
  unsub?.()
  unsub = null
  for (const url of thumbUrls.values()) {
    URL.revokeObjectURL(url)
  }
  thumbUrls.clear()
})
</script>

<template>
  <div class="project-browser">
    <p v-if="errorMessage" class="pb-error" role="alert">{{ errorMessage }}</p>

    <!-- 删除确认浮层（列出引用该着色器的所有场景） -->
    <div v-if="pendingDelete" class="pb-delete-confirm" role="alertdialog" aria-label="确认删除项目">
      <div class="pb-delete-head">
        <Icon name="warning" :size="16" />
        <strong>确认删除「{{ pendingDelete.project.name }}」？</strong>
      </div>
      <p v-if="pendingDelete.referencingScenes.length > 0" class="pb-delete-warn">
        以下 {{ pendingDelete.referencingScenes.length }} 个场景正在引用该着色器项目；删除后，这些场景中的对应引用将显示为「缺失」：
      </p>
      <ul v-if="pendingDelete.referencingScenes.length > 0" class="pb-ref-list">
        <li v-for="scn in pendingDelete.referencingScenes" :key="scn.id">
          <Icon name="scene" :size="12" />
          <span>{{ scn.name }}</span>
        </li>
      </ul>
      <p v-else class="pb-delete-note">此操作不可撤销，项目将从当前浏览器本地存储中移除。</p>
      <div class="pb-delete-actions">
        <button type="button" @click="pendingDelete = null">取消</button>
        <button type="button" class="danger-btn" @click="confirmDelete">确认删除</button>
      </div>
    </div>

    <!-- 新建快捷栏 -->
    <div class="pb-create-bar">
      <button type="button" class="pb-create-btn" @click="handleCreateMaterial">
        <Icon name="materialOutput" :size="13" />
        <span>新建着色器</span>
      </button>
      <button type="button" class="pb-create-btn" @click="handleCreateMrt">
        <Icon name="mrtOutput" :size="13" />
        <span>新建 MRT</span>
      </button>
      <button type="button" class="pb-create-btn" @click="handleCreateAggregate">
        <Icon name="aggregate" :size="13" />
        <span>自定义节点</span>
      </button>
      <button type="button" class="pb-create-btn is-scene" @click="handleCreateScene">
        <Icon name="scene" :size="13" />
        <span>新建场景</span>
      </button>
      <button type="button" class="pb-create-btn pb-import-btn" @click="importInput?.click()">
        <Icon name="import" :size="13" />
        <span>导入 JSON / 场景包</span>
      </button>
    </div>

    <!-- 筛选与搜索 -->
    <div class="pb-toolbar">
      <div class="pb-filter-tabs" role="tablist" aria-label="项目类型筛选">
        <button
          v-for="tab in (['all', 'shader', 'aggregate', 'scene'] as const)"
          :key="tab"
          type="button"
          :class="{ active: kindFilter === tab }"
          @click="kindFilter = tab"
        >
          <span>{{ tab === 'all' ? '全部' : kindLabel(tab) }}</span>
          <small>{{ counts[tab] }}</small>
        </button>
      </div>
      <label class="pb-search">
        <Icon name="search" :size="13" />
        <input v-model="searchQuery" type="search" placeholder="搜索项目名称…" aria-label="搜索项目" />
      </label>
    </div>

    <!-- 项目列表 -->
    <div class="pb-list">
      <div v-if="loading && projects.length === 0" class="pb-empty">正在读取本地项目库…</div>
      <div v-else-if="filteredProjects.length === 0" class="pb-empty">
        暂无匹配的项目，可点击上方按钮新建或导入。
      </div>
      <article
        v-for="item in filteredProjects"
        :key="item.id"
        class="pb-row"
        :class="{
          active:
            item.kind === 'scene'
              ? shell.view.value === 'scene' && item.id === scene.currentSceneId.value
              : shell.view.value !== 'scene' && item.id === editor.currentProjectId.value,
        }"
      >
        <button type="button" class="pb-row-main" @click="handleOpen(item)">
          <span class="pb-thumb" :class="`kind-${item.kind}`">
            <img v-if="thumbUrlMap[item.id]" :src="thumbUrlMap[item.id]" alt="" />
            <Icon v-else :name="kindIcon(item.kind)" :size="18" />
          </span>
          <span class="pb-meta">
            <span class="pb-title-line">
              <input
                v-if="renamingId === item.id"
                v-model="renameDraft"
                class="pb-rename-input"
                maxlength="60"
                @click.stop
                @keydown.enter.prevent="commitRename(item)"
                @keydown.escape.prevent="renamingId = null"
                @blur="commitRename(item)"
              />
              <strong v-else>{{ item.name }}</strong>
              <span class="pb-kind-pill" :class="`kind-${item.kind}`">{{ kindLabel(item.kind) }}</span>
              <span
                v-if="
                  item.kind === 'scene'
                    ? shell.view.value === 'scene' && item.id === scene.currentSceneId.value
                    : shell.view.value !== 'scene' && item.id === editor.currentProjectId.value
                "
                class="pb-active-pill"
              >
                当前
              </span>
            </span>
            <small class="pb-time">更新于 {{ formatUpdatedAt(item.updatedAt) }}</small>
          </span>
        </button>

        <div class="pb-row-actions">
          <button v-tip="'重命名'" type="button" class="pb-act" aria-label="重命名" @click="startRename(item)">
            <Icon name="edit" :size="13" />
          </button>
          <button v-tip="'复制项目'" type="button" class="pb-act" aria-label="复制项目" @click="handleDuplicate(item)">
            <Icon name="copy" :size="13" />
          </button>
          <button v-tip="'导出备份'" type="button" class="pb-act" aria-label="导出备份" @click="handleExport(item)">
            <Icon name="export" :size="13" />
          </button>
          <button
            v-tip="'删除项目'"
            type="button"
            class="pb-act is-danger"
            aria-label="删除项目"
            @click="requestDelete(item)"
          >
            <Icon name="trash" :size="13" />
          </button>
        </div>
      </article>
    </div>

    <p class="pb-footnote">
      项目与贴图/模型保存在当前浏览器本地存储（IndexedDB）中；为防止浏览器清理本地数据，建议定期导出备份。
    </p>

    <input ref="importInput" hidden type="file" accept=".json,.zip,application/json,application/zip" @change="handleImportFile" />
  </div>
</template>

<style scoped>
.project-browser {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pb-error {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid rgba(248, 113, 113, 0.4);
  background: rgba(127, 29, 29, 0.25);
  color: #fecaca;
  font-size: 12px;
}
.pb-delete-confirm {
  padding: 12px;
  border-radius: 8px;
  border: 1px solid rgba(248, 113, 113, 0.42);
  background: rgba(69, 18, 24, 0.42);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pb-delete-head {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #fecaca;
  font-size: 12.5px;
}
.pb-delete-warn,
.pb-delete-note {
  margin: 0;
  font-size: 11.5px;
  color: #f8d4d8;
  line-height: 1.5;
}
.pb-ref-list {
  margin: 0;
  padding: 6px 10px;
  list-style: none;
  border-radius: 6px;
  background: rgba(8, 11, 18, 0.6);
  display: grid;
  gap: 4px;
}
.pb-ref-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #ffe4e6;
}
.pb-delete-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.pb-delete-actions button {
  height: 28px;
  padding: 0 11px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-1);
  font-size: 11.5px;
}
.pb-delete-actions .danger-btn {
  border-color: rgba(248, 113, 113, 0.55);
  background: rgba(220, 38, 38, 0.72);
  color: #ffffff;
  font-weight: 600;
}
.pb-create-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pb-create-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-1);
  font-size: 11.5px;
  font-weight: 540;
}
.pb-create-btn:hover {
  background: var(--raised);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.pb-create-btn.is-scene {
  border-color: rgba(52, 211, 153, 0.34);
  background: rgba(16, 42, 36, 0.55);
  color: #bbf7d0;
}
.pb-create-btn.is-scene:hover {
  border-color: rgba(52, 211, 153, 0.65);
}
.pb-import-btn {
  margin-left: auto;
}
.pb-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.pb-filter-tabs {
  display: inline-flex;
  gap: 3px;
  padding: 2px;
  border-radius: 6px;
  background: #080c14;
  border: 1px solid var(--border);
}
.pb-filter-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-2);
}
.pb-filter-tabs button small {
  font: 10px var(--mono);
  color: var(--text-3);
}
.pb-filter-tabs button.active {
  background: var(--accent-bg-strong);
  color: #ecfcff;
}
.pb-filter-tabs button.active small {
  color: var(--accent);
}
.pb-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  flex: 1;
  min-width: 150px;
  max-width: 240px;
  padding: 0 8px;
  border-radius: 6px;
  background: #0a0f1a;
  border: 1px solid var(--border);
  color: var(--text-3);
}
.pb-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font-size: 11.5px;
}
.pb-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: min(420px, 52vh);
  overflow-y: auto;
  padding-right: 2px;
}
.pb-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--text-3);
  font-size: 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
}
.pb-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(13, 19, 31, 0.72);
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.pb-row:hover {
  border-color: var(--border-strong);
  background: rgba(18, 27, 44, 0.88);
}
.pb-row.active {
  border-color: var(--accent-border);
  background: rgba(14, 34, 46, 0.56);
}
.pb-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  padding: 0;
  background: transparent;
  border: 0;
  color: inherit;
}
.pb-thumb {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  overflow: hidden;
  display: grid;
  place-items: center;
  flex: none;
  background: #0b111e;
  border: 1px solid var(--border);
  color: var(--accent);
}
.pb-thumb.kind-aggregate {
  color: #38bdf8;
}
.pb-thumb.kind-scene {
  color: #34d399;
}
.pb-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pb-meta {
  display: grid;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.pb-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.pb-title-line strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pb-rename-input {
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--accent-border);
  background: #090e18;
  color: #ffffff;
  font-size: 12px;
  outline: none;
  width: 180px;
}
.pb-kind-pill {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(56, 232, 255, 0.12);
  color: #98f2ff;
  flex: none;
}
.pb-kind-pill.kind-aggregate {
  background: rgba(56, 189, 248, 0.14);
  color: #93e4ff;
}
.pb-kind-pill.kind-scene {
  background: rgba(52, 211, 153, 0.14);
  color: #86efac;
}
.pb-active-pill {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 9.5px;
  font-weight: 600;
  background: rgba(46, 229, 157, 0.18);
  color: #a7f3d0;
  flex: none;
}
.pb-time {
  font: 10.5px var(--mono);
  color: var(--text-3);
}
.pb-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
}
.pb-act {
  width: 26px;
  height: 26px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  color: var(--text-2);
  background: transparent;
  border: 1px solid transparent;
}
.pb-act:hover {
  background: var(--surface);
  border-color: var(--border);
  color: var(--text-1);
}
.pb-act.is-danger:hover {
  background: rgba(127, 29, 29, 0.34);
  border-color: rgba(248, 113, 113, 0.42);
  color: #fecaca;
}
.pb-footnote {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.5;
}
</style>
