/**
 * 繁星（Starry）多项目工作区统一 IndexedDB 连接器（`starry.workspace.v1`）。
 * 共同托管 `projects`（着色器 / 自定义节点 / 场景项目记录）与 `models`（原始 `.glb`/`.gltf` 模型二进制载荷）两个对象仓库，
 * 零框架依赖、零 WebGPU 依赖，供 `ProjectStore` 与 `ModelBlobStore` 共享同一连接。
 */

export const WORKSPACE_DB_NAME = 'starry.workspace.v1'
export const PROJECTS_STORE_NAME = 'projects'
export const MODELS_STORE_NAME = 'models'
const WORKSPACE_DB_VERSION = 1

let dbPromise: Promise<IDBDatabase | null> | null = null

/** 打开或复用 `starry.workspace.v1` IndexedDB 实例（隐私模式或不支持时安全返回 `null`）。 */
export function openWorkspaceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise

  const pending = new Promise<IDBDatabase | null>(resolve => {
    try {
      const req = indexedDB.open(WORKSPACE_DB_NAME, WORKSPACE_DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(PROJECTS_STORE_NAME)) {
          const ps = db.createObjectStore(PROJECTS_STORE_NAME, { keyPath: 'id' })
          ps.createIndex('updatedAt', 'updatedAt', { unique: false })
          ps.createIndex('kind', 'kind', { unique: false })
        }
        if (!db.objectStoreNames.contains(MODELS_STORE_NAME)) {
          const ms = db.createObjectStore(MODELS_STORE_NAME, { keyPath: 'id' })
          ms.createIndex('sha256', 'sha256', { unique: false })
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

/** 请求浏览器持久化存储配额（降低 Safari/Chrome 长期未访问时清理本地数据的风险）。 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      const already = await navigator.storage.persisted?.()
      if (already) return true
      return await navigator.storage.persist()
    }
  } catch {
    /* 不支持或被浏览器策略拒绝时安全忽略 */
  }
  return false
}
