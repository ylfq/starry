/**
 * 多项目工作区会话、IndexedDB 异步持久化、localStorage 同步镜像与按项目隔离的撤销/重做历史栈。
 *
 * 规则：
 * - 所有项目（shader / aggregate / scene）持久化在 IndexedDB `starry.workspace.v1` / `projects`；
 * - 保留 `starry.shader.document.v1` 作为当前活动项目的同步镜像，用于 `pagehide` 兜底；启动时若镜像更新则以镜像为准；
 * - 首次升级时自动将旧单文档槽迁移为首个项目，并保留只读备份键；
 * - 新建、载入案例、导入 `.starry.json` 一律创建新项目而非覆盖当前项目，撤销时自动回到上一个打开的项目；
 * - 内存撤销栈按项目 ID 独立保存（本次会话内在项目与场景之间来回切换不丢失）；
 * - 贴图与模型垃圾回收统一在启动期扫描全部项目后执行，绝不在单项目内误删其他项目资源。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { showcaseDocument, showcaseInfo } from '../../showcase'
import {
  formatVersionLabel,
  parseDocumentDetailed,
  serializeDocumentCompact,
  type DocumentState,
} from './DocumentCodec'
import {
  generateProjectId,
  getProjectRecord,
  LEGACY_DOCUMENT_STORAGE_KEY,
  LEGACY_MIGRATION_BACKUP_KEY,
  listAllProjectRecords,
  putProjectRecord,
  readCurrentProjectId,
  readMirrorSnapshot,
  runWorkspaceAssetGc,
  subscribeProjectChanges,
  writeCurrentProjectId,
  writeMirrorSnapshot,
  type ProjectKind,
  type ProjectRecord,
} from './ProjectStore'
import { DOCUMENT_SCHEMA_VERSION } from './VersionMigration'

const INCOMPATIBLE_BACKUP_KEY = 'starry.shader.document.incompatible-backup.v1'
const HISTORY_LIMIT = 70

type HistoryEntry =
  | { readonly kind: 'snapshot'; readonly json: string }
  | { readonly kind: 'project-switch'; readonly targetProjectId: string }

interface ProjectHistoryBucket {
  history: HistoryEntry[]
  future: HistoryEntry[]
}

export function createDefaultDocument(): DocumentState {
  const starter = showcaseDocument('amber')
  return {
    mode: 'shader',
    name: showcaseInfo('amber').title,
    preset: 'amber',
    graph: starter.graph,
    ...(starter.aggregates?.length ? { aggregates: [...starter.aggregates] } : {}),
  }
}

function projectKindOfDoc(d: DocumentState): Exclude<ProjectKind, 'scene'> {
  return d.mode === 'aggregate' ? 'aggregate' : 'shader'
}

interface InitialSyncLoad {
  readonly document: DocumentState
  readonly notice: string
  readonly rawLegacyText: string | null
  readonly mirrorProjectId: string | null
  readonly mirrorUpdatedAt: number
}

function loadSyncMirror(): InitialSyncLoad {
  const mirror = readMirrorSnapshot()
  if (!mirror.payload) {
    return {
      document: createDefaultDocument(),
      notice: '',
      rawLegacyText: null,
      mirrorProjectId: null,
      mirrorUpdatedAt: 0,
    }
  }

  const parsed = parseDocumentDetailed(mirror.payload)
  if (parsed.ok) {
    const conv = parsed.conversion
    let notice = ''
    if (conv.versionIncompatible && conv.sourceVersion !== null) {
      notice = `本地存档版本（${formatVersionLabel(conv.sourceVersion)} → v${conv.targetVersion}）已自动更新并通过全部节点检查`
    } else if (conv.converted) {
      notice = '本地存档已自动补齐新版本默认参数并通过全部节点检查'
    }
    return {
      document: parsed.document,
      notice,
      rawLegacyText: mirror.payload,
      mirrorProjectId: mirror.projectId,
      mirrorUpdatedAt: mirror.updatedAt,
    }
  }

  try {
    localStorage.setItem(INCOMPATIBLE_BACKUP_KEY, mirror.payload)
  } catch {
    /* 忽略受限存储 */
  }
  return {
    document: createDefaultDocument(),
    notice: `${parsed.error}；已保留原始缓存备份并加载默认项目`,
    rawLegacyText: null,
    mirrorProjectId: null,
    mirrorUpdatedAt: 0,
  }
}

export interface UseDocumentOptions {
  readonly onDocumentSwitched?: (nextDoc: DocumentState) => void
}

/** 管理当前活动项目、异步 IndexedDB 工作区加载、同步镜像兜底与按项目隔离的撤销/重做栈。 */
export function useDocument(options: UseDocumentOptions = {}) {
  const syncInit = loadSyncMirror()
  const initialProjectId =
    syncInit.mirrorProjectId || readCurrentProjectId() || generateProjectId(projectKindOfDoc(syncInit.document))

  const currentProjectId = ref<string>(initialProjectId)
  const currentCreatedAt = ref<number>(Date.now())
  const workspaceReady = ref<boolean>(false)
  const doc = ref<DocumentState>(syncInit.document)
  let pendingStartupNotice = syncInit.notice
  const saveStatus = ref('已保存到本地')

  /** 按项目 ID 独立保存的内存撤销/重做栈（仅限本次会话）。 */
  const historyBuckets = new Map<string, ProjectHistoryBucket>()
  const historyTick = ref(0)

  function bucketOf(projectId: string): ProjectHistoryBucket {
    let bucket = historyBuckets.get(projectId)
    if (!bucket) {
      bucket = { history: [], future: [] }
      historyBuckets.set(projectId, bucket)
    }
    return bucket
  }

  const canUndo = computed(() => {
    void historyTick.value
    return bucketOf(currentProjectId.value).history.length > 0
  })
  const canRedo = computed(() => {
    void historyTick.value
    return bucketOf(currentProjectId.value).future.length > 0
  })

  let transaction = ''
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let suppressNextWatch = false
  let unsubProjectChanges: (() => void) | null = null

  function consumeStartupNotice(): string {
    const message = pendingStartupNotice
    pendingStartupNotice = ''
    return message
  }

  function endTransaction(): void {
    transaction = ''
  }

  function remember(key = ''): void {
    if (key && key === transaction) return
    const bucket = bucketOf(currentProjectId.value)
    const snapshot = JSON.stringify(doc.value)
    const last = bucket.history.at(-1)
    if (!last || last.kind !== 'snapshot' || last.json !== snapshot) {
      bucket.history.push({ kind: 'snapshot', json: snapshot })
      if (bucket.history.length > HISTORY_LIMIT) bucket.history.shift()
    }
    bucket.future = []
    transaction = key
    historyTick.value++
  }

  /** 将当前打开的项目同步写入镜像并异步落盘至 IndexedDB `ProjectStore`。 */
  function persistSyncAndAsync(): Promise<void> {
    clearTimeout(saveTimer)
    const projectId = currentProjectId.value
    const snapshotDoc = doc.value
    const compact = serializeDocumentCompact(snapshotDoc)
    const now = Date.now()
    writeCurrentProjectId(projectId)
    writeMirrorSnapshot(projectId, compact, now)
    saveStatus.value = '已保存到本地'
    return putProjectRecord({
      id: projectId,
      kind: projectKindOfDoc(snapshotDoc),
      name: snapshotDoc.name,
      createdAt: currentCreatedAt.value,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: compact,
    }).catch(() => {
      saveStatus.value = '本地保存不可用'
    })
  }

  function persistSyncMirrorOnly(): void {
    clearTimeout(saveTimer)
    const projectId = currentProjectId.value
    const compact = serializeDocumentCompact(doc.value)
    const now = Date.now()
    writeCurrentProjectId(projectId)
    writeMirrorSnapshot(projectId, compact, now)
    void putProjectRecord({
      id: projectId,
      kind: projectKindOfDoc(doc.value),
      name: doc.value.name,
      createdAt: currentCreatedAt.value,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: compact,
    })
  }

  function applyLoadedDoc(projectId: string, nextDoc: DocumentState, createdAt: number): void {
    suppressNextWatch = true
    currentProjectId.value = projectId
    currentCreatedAt.value = createdAt
    doc.value = nextDoc
    endTransaction()
    writeCurrentProjectId(projectId)
    writeMirrorSnapshot(projectId, serializeDocumentCompact(nextDoc), Date.now())
    historyTick.value++
    options.onDocumentSwitched?.(nextDoc)
  }

  /** 按 ID 打开已有着色器或自定义节点项目（先保存当前项目，保留各项目独立撤销栈）。 */
  async function openProject(projectId: string): Promise<boolean> {
    if (projectId === currentProjectId.value) return true
    await persistSyncAndAsync()
    const record = await getProjectRecord(projectId)
    if (!record || record.kind === 'scene') return false
    const parsed = parseDocumentDetailed(record.payload)
    if (!parsed.ok) return false
    applyLoadedDoc(record.id, parsed.document, record.createdAt)
    return true
  }

  /**
   * 新建一份独立项目并立即同步切换过去（永不覆盖原项目）。
   * 若 `recordUndoSwitch` 为真，在新项目撤销栈底压入回退标记，按 Ctrl+Z 可直接回到上一个打开的项目。
   */
  function createProject(
    nextDoc: DocumentState,
    opts?: { recordUndoSwitch?: boolean },
  ): string {
    const prevProjectId = currentProjectId.value
    persistSyncMirrorOnly()
    const now = Date.now()
    const kind = projectKindOfDoc(nextDoc)
    const newId = generateProjectId(kind)
    const compact = serializeDocumentCompact(nextDoc)
    void putProjectRecord({
      id: newId,
      kind,
      name: nextDoc.name,
      createdAt: now,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: compact,
    })
    const nextBucket = bucketOf(newId)
    nextBucket.history =
      opts?.recordUndoSwitch !== false && prevProjectId && prevProjectId !== newId
        ? [{ kind: 'project-switch', targetProjectId: prevProjectId }]
        : []
    nextBucket.future = []
    applyLoadedDoc(newId, nextDoc, now)
    return newId
  }

  /** 在当前项目的撤销/重做栈中恢复一步；遇到跨项目切换标记时自动切回目标项目并保留双向历史。 */
  async function stepHistory(direction: 'undo' | 'redo'): Promise<void> {
    const curId = currentProjectId.value
    const bucket = bucketOf(curId)
    const source = direction === 'undo' ? bucket.history : bucket.future
    const dest = direction === 'undo' ? bucket.future : bucket.history
    const entry = source.pop()
    if (!entry) return
    endTransaction()

    if (entry.kind === 'snapshot') {
      dest.push({ kind: 'snapshot', json: JSON.stringify(doc.value) })
      doc.value = JSON.parse(entry.json) as DocumentState
      historyTick.value++
      return
    }

    // 跨项目撤销/重做：切回原项目并在原项目对侧栈压入返回当前项目的标记
    const targetId = entry.targetProjectId
    const ok = await openProject(targetId)
    if (!ok) {
      historyTick.value++
      return
    }
    const targetBucket = bucketOf(targetId)
    const targetOpposite = direction === 'undo' ? targetBucket.future : targetBucket.history
    targetOpposite.push({ kind: 'project-switch', targetProjectId: curId })
    historyTick.value++
  }

  function undo(): void {
    void stepHistory('undo')
  }

  function redo(): void {
    void stepHistory('redo')
  }

  /** 当外部（如项目浏览器）删除当前打开的项目时，自动切换到剩余项目或创建默认项目。 */
  async function ensureActiveProjectExists(): Promise<void> {
    const existing = await getProjectRecord(currentProjectId.value)
    if (existing && existing.kind !== 'scene') return
    const all = await listAllProjectRecords()
    const fallback = all.find(r => r.kind !== 'scene')
    if (fallback) {
      const parsed = parseDocumentDetailed(fallback.payload)
      if (parsed.ok) {
        applyLoadedDoc(fallback.id, parsed.document, fallback.createdAt)
        return
      }
    }
    createProject(createDefaultDocument(), { recordUndoSwitch: false })
  }

  /** 启动期异步加载 IndexedDB 工作区、执行首次单文档槽迁移与跨项目贴图/模型统一垃圾回收。 */
  async function bootstrapWorkspace(): Promise<void> {
    try {
      const existingProjects = await listAllProjectRecords()
      const nonSceneProjects = existingProjects.filter(p => p.kind !== 'scene')

      if (nonSceneProjects.length === 0) {
        // 首次升级迁移：保留旧 localStorage 存档备份，并将当前文档写入首个项目
        if (syncInit.rawLegacyText) {
          try {
            if (!localStorage.getItem(LEGACY_MIGRATION_BACKUP_KEY)) {
              localStorage.setItem(LEGACY_MIGRATION_BACKUP_KEY, syncInit.rawLegacyText)
            }
          } catch {
            /* 忽略受限存储 */
          }
        }
        const now = Date.now()
        const firstId = currentProjectId.value
        currentCreatedAt.value = now
        const compact = serializeDocumentCompact(doc.value)
        await putProjectRecord({
          id: firstId,
          kind: projectKindOfDoc(doc.value),
          name: doc.value.name,
          createdAt: now,
          updatedAt: now,
          schemaVersion: DOCUMENT_SCHEMA_VERSION,
          payload: compact,
        })
        writeCurrentProjectId(firstId)
        writeMirrorSnapshot(firstId, compact, now)
      } else {
        // 选择要恢复的项目：优先上次打开的 ID，否则取最新修改的着色器/自定义节点项目
        const wantedId = readCurrentProjectId()
        let chosen: ProjectRecord =
          (wantedId ? nonSceneProjects.find(p => p.id === wantedId) : undefined) ?? nonSceneProjects[0]!

        // 若 pagehide 同步镜像对应的就是该项目且时间戳比 IDB 更新，则以镜像为准并回写 IDB
        const useMirror =
          syncInit.mirrorProjectId === chosen.id &&
          syncInit.mirrorUpdatedAt > chosen.updatedAt &&
          Boolean(syncInit.rawLegacyText)

        if (useMirror) {
          const compact = serializeDocumentCompact(syncInit.document)
          const updated: ProjectRecord = {
            ...chosen,
            name: syncInit.document.name,
            updatedAt: syncInit.mirrorUpdatedAt,
            schemaVersion: DOCUMENT_SCHEMA_VERSION,
            payload: compact,
          }
          await putProjectRecord(updated)
          chosen = updated
          applyLoadedDoc(chosen.id, syncInit.document, chosen.createdAt)
        } else {
          const parsed = parseDocumentDetailed(chosen.payload)
          if (parsed.ok) {
            const conv = parsed.conversion
            if (conv.versionIncompatible && conv.sourceVersion !== null && !pendingStartupNotice) {
              pendingStartupNotice = `项目「${parsed.document.name}」已自动更新至 v${conv.targetVersion}`
            }
            applyLoadedDoc(chosen.id, parsed.document, chosen.createdAt)
          } else {
            // 当前记录异常则降级创建默认项目
            createProject(createDefaultDocument(), { recordUndoSwitch: false })
          }
        }
      }

      // 跨项目统一回收未被引用的贴图与 3D 模型二进制载荷
      await runWorkspaceAssetGc(Object.keys(doc.value.assets ?? {}))
    } finally {
      workspaceReady.value = true
    }
  }

  watch(
    doc,
    () => {
      if (suppressNextWatch) {
        suppressNextWatch = false
        return
      }
      saveStatus.value = '保存中…'
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        void persistSyncAndAsync()
      }, 320)
    },
    { deep: true },
  )

  onMounted(() => {
    void bootstrapWorkspace()
    unsubProjectChanges = subscribeProjectChanges(evt => {
      if (evt.type === 'delete' && evt.projectId === currentProjectId.value) {
        void ensureActiveProjectExists()
      } else if (evt.type === 'put' && evt.projectId === currentProjectId.value) {
        // 如果项目浏览器重命名了当前打开的项目，同步文档名
        void getProjectRecord(evt.projectId).then(rec => {
          if (rec && rec.id === currentProjectId.value && rec.name !== doc.value.name) {
            suppressNextWatch = true
            doc.value.name = rec.name
          }
        })
      }
    })
    window.addEventListener('pagehide', persistSyncMirrorOnly)
    window.addEventListener('pointerdown', endTransaction, true)
  })

  onBeforeUnmount(() => {
    persistSyncMirrorOnly()
    unsubProjectChanges?.()
    unsubProjectChanges = null
    window.removeEventListener('pagehide', persistSyncMirrorOnly)
    window.removeEventListener('pointerdown', endTransaction, true)
  })

  return {
    currentProjectId,
    workspaceReady,
    doc,
    saveStatus,
    consumeStartupNotice,
    canUndo,
    canRedo,
    remember,
    endTransaction,
    undo,
    redo,
    openProject,
    createProject,
    persistNow: persistSyncAndAsync,
  }
}

export { LEGACY_DOCUMENT_STORAGE_KEY }
