/**
 * 文档持久化与撤销/重做历史栈组合式函数。
 * 文档是保存与历史记录的唯一数据源；连续拖拽或滑块调参期间通过事务键合并为单条历史快照。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { pruneAssetBlobsOnStartup } from '../gpu'
import { showcaseDocument, showcaseInfo } from '../showcase'
import { parseDocument, type DocumentState } from './DocumentCodec'

const storageKey = 'starry.shader.document.v1'
const legacyStorageKey = 'strata.shader.document.v1'
const historyLimit = 70

/** 尝试从 `localStorage` 恢复上次文档（自动兼容旧版存储键并透明迁移旧版 2D 纹理图），损坏或不可用时回退至默认三维材质着色器。 */
function loadDocument(): DocumentState {
  try {
    const saved = localStorage.getItem(storageKey) ?? localStorage.getItem(legacyStorageKey)
    if (saved) return parseDocument(saved)
  } catch {
    // 禁用本地存储、缓存损坏或版本不兼容时，仍可从默认三维材质着色器开始编辑
  }
  const starter = showcaseDocument('amber')
  return {
    mode: 'shader',
    name: showcaseInfo('amber').title,
    preset: 'amber',
    graph: starter.graph,
    ...(starter.aggregates?.length ? { aggregates: [...starter.aggregates] } : {}),
  }
}

/** 管理当前活动文档、本地节流自动保存以及有界撤销/重做栈。 */
export function useDocument() {
  const doc = ref<DocumentState>(loadDocument())
  const saveStatus = ref('已保存到本地')
  const history = ref<string[]>([])
  const future = ref<string[]>([])
  const canUndo = computed(() => history.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  let transaction = ''
  let saveTimer: ReturnType<typeof setTimeout> | undefined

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

  /** 立即将当前文档序列化写入本地存储。 */
  function persist(): void {
    clearTimeout(saveTimer)
    try {
      localStorage.setItem(storageKey, JSON.stringify(doc.value))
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

  return { doc, saveStatus, canUndo, canRedo, remember, endTransaction, undo, redo }
}
