/**
 * 用户上传位图资产的 IndexedDB 二进制 `Blob` 持久化仓库（配合进程内热缓存）。
 * 将大体积贴图载荷彻底剥离出响应式 `DocumentState`、撤销/重做 JSON 快照栈与 `localStorage`（5MB 限额），
 * 仅在导出 `.starry.json` 单文件存档时按需编码为 Base64 DataURL。
 */

const DB_NAME = 'starry.textureAssets.v1'
const STORE_NAME = 'blobs'
const DB_VERSION = 1

interface StoredBlobEntry {
  id: string
  blob: Blob
  updatedAt: number
}

const MAX_MEM_BLOBS = 32

/** 会话级有界 LRU 同步热缓存：当前会话上传或已从 IndexedDB 读取过的贴图立即可得，同时避免标签页内存无界增长。 */
const memBlobs = new Map<string, Blob>()
let dbPromise: Promise<IDBDatabase | null> | null = null

function cacheMemBlob(assetId: string, blob: Blob): void {
  memBlobs.delete(assetId)
  memBlobs.set(assetId, blob)
  while (memBlobs.size > MAX_MEM_BLOBS) {
    const oldest = memBlobs.keys().next().value
    if (oldest === undefined) break
    memBlobs.delete(oldest)
  }
}

function openAssetDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise

  const pending = new Promise<IDBDatabase | null>(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        db.onclose = () => {
          if (dbPromise === pending) dbPromise = null
        }
        db.onversionchange = () => {
          db.close()
          if (dbPromise === pending) dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => {
        if (dbPromise === pending) dbPromise = null
        resolve(null)
      }
      req.onblocked = () => {
        if (dbPromise === pending) dbPromise = null
        resolve(null)
      }
    } catch {
      if (dbPromise === pending) dbPromise = null
      resolve(null)
    }
  })
  dbPromise = pending
  return pending
}

/** 将 `data:image/...` Base64（或 URL 编码）字符串解码为原生二进制 `Blob`。 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('无效的 DataURL')
  const meta = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  const mimeMatch = /^data:([^;,]+)/i.exec(meta)
  const mime = mimeMatch?.[1] ?? 'image/png'

  if (/;base64/i.test(meta)) {
    const bin = atob(payload)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i)
    }
    return new Blob([bytes], { type: mime })
  }
  return new Blob([decodeURIComponent(payload)], { type: mime })
}

/** 将二进制 `Blob` 编码为标准 `data:image/...;base64,...` 字符串（供 `.starry.json` 导出内联使用）。 */
export function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () =>
        typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('编码 DataURL 失败'))
      reader.onerror = () => reject(new Error('编码 DataURL 失败'))
      reader.readAsDataURL(blob)
    })
  }
  return blob.arrayBuffer().then(buf => {
    const bytes = new Uint8Array(buf)
    let bin = ''
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
    return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`
  })
}

/** 同步读取当前会话热缓存中的贴图 `Blob`（未命中时返回 `undefined`）。 */
export function peekAssetBlob(assetId: string): Blob | undefined {
  return memBlobs.get(assetId)
}

/** 写入贴图二进制 `Blob`（立即更新有界内存热缓存，并异步持久化至 IndexedDB）。 */
export async function putAssetBlob(assetId: string, blob: Blob): Promise<void> {
  cacheMemBlob(assetId, blob)
  const db = await openAssetDb()
  if (!db) return

  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const entry: StoredBlobEntry = { id: assetId, blob, updatedAt: Date.now() }
      tx.objectStore(STORE_NAME).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** 将内联 DataURL 安全解码为二进制 `Blob` 后写入热缓存与 IndexedDB（异常格式安全忽略，不抛出同步异常）。 */
export async function putAssetDataUrl(assetId: string, dataUrl: string): Promise<void> {
  let blob: Blob
  try {
    blob = dataUrlToBlob(dataUrl)
  } catch {
    return
  }
  await putAssetBlob(assetId, blob)
}

/** 读取指定 `assetId` 的二进制 `Blob`（优先命中内存缓存，未命中则从 IndexedDB 异步加载并回填）。 */
export async function getAssetBlob(assetId: string): Promise<Blob | undefined> {
  const cached = memBlobs.get(assetId)
  if (cached) {
    cacheMemBlob(assetId, cached)
    return cached
  }

  const db = await openAssetDb()
  if (!db) return undefined

  return new Promise<Blob | undefined>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(assetId)
      req.onsuccess = () => {
        const res = req.result as StoredBlobEntry | undefined
        if (res && res.blob instanceof Blob) {
          cacheMemBlob(assetId, res.blob)
          resolve(res.blob)
        } else {
          resolve(undefined)
        }
      }
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

/** 读取指定 `assetId` 并编码为 DataURL（供项目 `.starry.json` 导出时内联嵌入）。 */
export async function getAssetDataUrl(assetId: string): Promise<string | undefined> {
  const blob = await getAssetBlob(assetId)
  if (!blob) return undefined
  return blobToDataUrl(blob)
}

/**
 * 启动期轻量垃圾回收：保留当前活动文档引用的全部 `assetId` 以及最近更新的 `maxRetained` 条贴图，
 * 既防止跨会话长期累积孤立大文件，又确保当前会话内的撤销/重做与最近编辑贴图安全无损。
 */
export async function pruneAssetBlobsOnStartup(
  activeIds: Iterable<string>,
  maxRetained = 48,
): Promise<void> {
  const keep = new Set(activeIds)
  for (const id of [...memBlobs.keys()]) {
    if (!keep.has(id)) memBlobs.delete(id)
  }
  const db = await openAssetDb()
  if (!db) return

  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const req = store.getAll()
      req.onsuccess = () => {
        const all = (req.result as StoredBlobEntry[] | undefined) ?? []
        const inactive = all
          .filter(item => !keep.has(item.id))
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        const toDelete = inactive.slice(Math.max(0, maxRetained - keep.size))
        for (const victim of toDelete) {
          store.delete(victim.id)
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
