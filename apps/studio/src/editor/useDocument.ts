/**
 * 文档持久化与撤销/重做历史栈组合式函数。
 * 文档是保存与历史记录的唯一数据源；连续拖拽或滑块调参期间通过事务键合并为单条历史快照。
 * 本地恢复时若检测到版本不兼容会先尝试转换，仅当全部节点检查无误时才允许加载，
 * 校验失败时保留原始缓存备份并安全回退至默认项目。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { pruneAssetBlobsOnStartup } from '../gpu'
import { showcaseDocument, showcaseInfo } from '../showcase'
import {
  parseDocumentDetailed,
  serializeDocumentCompact,
  type DocumentState,
} from './DocumentCodec'

const storageKey = 'starry.shader.document.v1'
const legacyStorageKey = 'strata.shader.document.v1'
const incompatibleBackupKey = 'starry.shader.document.incompatible-backup.v1'
const historyLimit = 70

function createDefaultDocument(): DocumentState {
  const starter = showcaseDocument('amber')
  return {
    mode: 'shader',
    name: showcaseInfo('amber').title,
    preset: 'amber',
    graph: starter.graph,
    ...(starter.aggregates?.length ? { aggregates: [...starter.aggregates] } : {}),
  }
}

interface InitialDocumentLoad {
  readonly document: DocumentState
  readonly notice: string
}

/**
 * 尝试从 `localStorage` 恢复上次文档：
 * - 版本不兼容或包含旧版字段时先尝试转换；
 * - 仅当所有节点通过严格检查时才加载并提示转换结果；
 * - 任意节点检查失败时拒绝加载，将原始存档备份至独立键后回退默认三维材质着色器。
 */
function loadDocument(): InitialDocumentLoad {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(storageKey) ?? localStorage.getItem(legacyStorageKey)
  } catch {
    return { document: createDefaultDocument(), notice: '' }
  }
  if (!saved) {
    return { document: createDefaultDocument(), notice: '' }
  }

  const parsed = parseDocumentDetailed(saved)
  if (parsed.ok) {
    const conv = parsed.conversion
    let notice = ''
    if (conv.versionIncompatible && conv.sourceVersion !== null) {
      notice = `本地存档版本（v${conv.sourceVersion} → v${conv.targetVersion}）已自动转换并通过全部节点检查`
    } else if (conv.converted) {
      notice = '本地旧版存档已自动兼容转换并通过全部节点检查'
    }
    return { document: parsed.document, notice }
  }

  try {
    localStorage.setItem(incompatibleBackupKey, saved)
  } catch {
    /* 存储受限时忽略备份写入 */
  }
  return {
    document: createDefaultDocument(),
    notice: `${parsed.error}；已保留原始缓存备份并加载默认项目`,
  }
}

/** 管理当前活动文档、本地节流自动保存以及有界撤销/重做栈。 */
export function useDocument() {
  const initial = loadDocument()
  const doc = ref<DocumentState>(initial.document)
  const startupNotice = ref(initial.notice)
  const saveStatus = ref('已保存到本地')
  const history = ref<string[]>([])
  const future = ref<string[]>([])
  const canUndo = computed(() => history.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  let transaction = ''
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  /** 消费并清空启动阶段的版本转换或校验回退提示。 */
  function consumeStartupNotice(): string {
    const message = startupNotice.value
    startupNotice.value = ''
    return message
  }

  /** 结束当前连续编辑事务，下次修改将记录新的历史快照。 */
  function endTransaction(): void {
    transaction = ''
  }

  /** 在修改文档前记录当前状态快照；同一事务键连续调用不会重复入栈。 */
  function remember(key = ''): void {
    if (key && key === transaction) return
    const snapshot = JSON.stringify(doc.value)
    if (history.value.at(-1) !== snapshot) {
      history.value.push(snapshot)
      if (history.value.length > historyLimit) history.value.shift()
    }
    future.value = []
    transaction = key
  }

  /** 在撤销栈与重做栈之间弹出并恢复快照。 */
  function restore(source: string[], destination: string[]): void {
    const snapshot = source.pop()
    if (!snapshot) return
    endTransaction()
    destination.push(JSON.stringify(doc.value))
    doc.value = JSON.parse(snapshot) as DocumentState
  }

  function undo(): void {
    restore(history.value, future.value)
  }

  function redo(): void {
    restore(future.value, history.value)
  }

  /** 立即将当前文档序列化为带 schema 版本号的 JSON 并写入本地存储。 */
  function persist(): void {
    clearTimeout(saveTimer)
    try {
      localStorage.setItem(storageKey, serializeDocumentCompact(doc.value))
      saveStatus.value = '已保存到本地'
    } catch {
      saveStatus.value = '本地保存不可用'
    }
  }

  watch(
    doc,
    () => {
      saveStatus.value = '保存中…'
      clearTimeout(saveTimer)
      saveTimer = setTimeout(persist, 320)
    },
    { deep: true },
  )

  onMounted(() => {
    persist()
    void pruneAssetBlobsOnStartup(Object.keys(doc.value.assets ?? {}))
    window.addEventListener('pagehide', persist)
    window.addEventListener('pointerdown', endTransaction, true)
  })
  onBeforeUnmount(() => {
    persist()
    window.removeEventListener('pagehide', persist)
    window.removeEventListener('pointerdown', endTransaction, true)
  })

  return {
    doc,
    saveStatus,
    startupNotice,
    consumeStartupNotice,
    canUndo,
    canRedo,
    remember,
    endTransaction,
    undo,
    redo,
  }
}
