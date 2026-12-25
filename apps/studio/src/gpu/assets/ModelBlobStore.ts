/**
 * 场景 3D 模型原始文件（`.glb` / 自包含 `.gltf`）IndexedDB 二进制仓库（`starry.workspace.v1` / `models`）。
 * 支持基于 SHA-256 摘要的自动去重、有界内存热缓存以及跨场景统一启动期垃圾回收。
 */

import { MODELS_STORE_NAME, openWorkspaceDb } from './WorkspaceDb'

/** 存盘于 `models` 对象仓库的单条模型文件记录。 */
export interface StoredModelBlobRecord {
  readonly id: string
  readonly name: string
  readonly byteSize: number
  readonly blob: Blob
  readonly sha256: string
  readonly updatedAt: number
}

const MAX_MEM_MODELS = 8
const memModels = new Map<string, StoredModelBlobRecord>()

function cacheMemModel(record: StoredModelBlobRecord): void {
  memModels.delete(record.id)
  memModels.set(record.id, record)
  while (memModels.size > MAX_MEM_MODELS) {
    const oldest = memModels.keys().next().value
    if (oldest === undefined) break
    memModels.delete(oldest)
  }
}

/** 计算二进制数据的 SHA-256 十六进制摘要（在非安全上下文或缺少 SubtleCrypto 时回退轻量 FNV-1a 摘要）。 */
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
      const hashBuf = await crypto.subtle.digest('SHA-256', buf)
      const bytes = new Uint8Array(hashBuf)
      let hex = ''
      for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i]!.toString(16).padStart(2, '0')
      }
      return hex
    }
  } catch {
    /* 回退至纯 JS 校验和 */
  }
  const bytes = new Uint8Array(buf)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i]!
    h1 = Math.imul(h1, 16777619)
    h2 ^= bytes[i]! ^ (i & 0xff)
    h2 = Math.imul(h2, 16777619)
  }
  return `fnv-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}-${bytes.length}`
}

/**
 * 将模型 `Blob` 写入 `ModelBlobStore`：若库中已存在相同 `sha256` 的模型文件则直接去重复用其 ID，
 * 否则分配新 ID 写入 IndexedDB 并返回最终记录。
 */
export async function putModelBlob(
  name: string,
  blob: Blob,
  preferredId?: string,
): Promise<StoredModelBlobRecord> {
  const sha256 = await computeBlobSha256(blob)

  // 先检查内存缓存是否已有同 sha256 记录
  for (const cached of memModels.values()) {
    if (cached.sha256 === sha256 && cached.byteSize === blob.size) {
      return cached
    }
  }

  const db = await openWorkspaceDb()
  if (db) {
    const existing = await new Promise<StoredModelBlobRecord | undefined>(resolve => {
      try {
        const tx = db.transaction(MODELS_STORE_NAME, 'readonly')
        const idx = tx.objectStore(MODELS_STORE_NAME).index('sha256')
        const req = idx.get(sha256)
        req.onsuccess = () => {
          const hit = req.result as StoredModelBlobRecord | undefined
          resolve(hit && hit.blob instanceof Blob && hit.byteSize === blob.size ? hit : undefined)
        }
        req.onerror = () => resolve(undefined)
      } catch {
        resolve(undefined)
      }
    })
    if (existing) {
      cacheMemModel(existing)
      return existing
    }
  }

  const token = globalThis.crypto?.randomUUID?.()?.slice(0, 10) ?? Math.random().toString(36).slice(2, 12)
  const record: StoredModelBlobRecord = {
    id: preferredId || `mdl_${token}`,
    name,
    byteSize: blob.size,
    blob,
    sha256,
    updatedAt: Date.now(),
  }
  cacheMemModel(record)

  if (db) {
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(MODELS_STORE_NAME, 'readwrite')
        tx.objectStore(MODELS_STORE_NAME).put(record)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }
  return record
}

/** 按 `modelBlobId` 读取模型二进制记录（优先命中内存热缓存，否则异步读 IndexedDB）。 */
export async function getModelBlobRecord(id: string): Promise<StoredModelBlobRecord | undefined> {
  const cached = memModels.get(id)
  if (cached) {
    cacheMemModel(cached)
    return cached
  }
  const db = await openWorkspaceDb()
  if (!db) return undefined

  return new Promise<StoredModelBlobRecord | undefined>(resolve => {
    try {
      const tx = db.transaction(MODELS_STORE_NAME, 'readonly')
      const req = tx.objectStore(MODELS_STORE_NAME).get(id)
      req.onsuccess = () => {
        const res = req.result as StoredModelBlobRecord | undefined
        if (res && res.blob instanceof Blob) {
          cacheMemModel(res)
          resolve(res)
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

/** 仅读取模型原始 `Blob`。 */
export async function getModelBlob(id: string): Promise<Blob | undefined> {
  return (await getModelBlobRecord(id))?.blob
}

/** 跨场景启动期垃圾回收：保留所有场景项目正在引用的 `modelBlobId`，清理孤立未引用模型文件。 */
export async function pruneModelBlobsOnStartup(referencedModelIds: Iterable<string>): Promise<void> {
  const keep = new Set(referencedModelIds)
  for (const id of [...memModels.keys()]) {
    if (!keep.has(id)) memModels.delete(id)
  }
  const db = await openWorkspaceDb()
  if (!db) return

  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(MODELS_STORE_NAME, 'readwrite')
      const store = tx.objectStore(MODELS_STORE_NAME)
      const req = store.getAllKeys()
      req.onsuccess = () => {
        const keys = (req.result as string[] | undefined) ?? []
        for (const key of keys) {
          if (!keep.has(key)) store.delete(key)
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
