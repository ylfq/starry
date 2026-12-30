/**
 * 多项目持久化仓库（IndexedDB `starry.workspace.v1` / `projects`）。
 * 统一存储 `shader`（着色器）、`aggregate`（自定义节点）与 `scene`（3D 预览场景）三种项目，
 * 提供 CRUD、变更广播、场景引用反查、跨项目贴图与模型垃圾回收以及持久化配额申请。
 */

import { pruneAssetBlobsOnStartup } from '../../gpu/assets/AssetBlobStore'
import { pruneModelBlobsOnStartup } from '../../gpu/assets/ModelBlobStore'
import {
  openWorkspaceDb,
  PROJECTS_STORE_NAME,
  requestPersistentStorage,
} from '../../gpu/assets/WorkspaceDb'
import { DOCUMENT_SCHEMA_VERSION } from './VersionMigration'

/** 项目顶层实体分类。 */
export type ProjectKind = 'shader' | 'aggregate' | 'scene'

/** 存盘于 IndexedDB `projects` 仓库的单条完整项目记录。 */
export interface ProjectRecord {
  id: string
  kind: ProjectKind
  name: string
  createdAt: number
  updatedAt: number
  schemaVersion: string
  /** 紧凑序列化后的文档 JSON（着色器/聚合为 `DocumentState`，场景为 `SceneDocument`）。 */
  payload: string
  /** 可选项目预览缩略图二进制对象。 */
  thumbnail?: Blob | undefined
}

/** 供项目浏览器列表展示的轻量项目摘要（省略大体积 `payload` 字符串）。 */
export interface ProjectSummary {
  readonly id: string
  readonly kind: ProjectKind
  readonly name: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly schemaVersion: string
  readonly thumbnail?: Blob | undefined
}

/** 指向当前打开项目 ID 的 localStorage 键。 */
export const CURRENT_PROJECT_ID_KEY = 'starry.workspace.current'
/** 指向当前打开场景项目 ID 的 localStorage 键。 */
export const CURRENT_SCENE_ID_KEY = 'starry.workspace.currentScene'
/** 保留的原单文档槽键，现用作当前编辑项目的同步镜像（用于 `pagehide` 兜底同步写盘）。 */
export const LEGACY_DOCUMENT_STORAGE_KEY = 'starry.shader.document.v1'
/** 同步镜像元数据键（记录镜像对应的 `projectId` 与 `updatedAt` 以便启动时判断镜像是否更新）。 */
export const MIRROR_META_STORAGE_KEY = 'starry.shader.document.mirrorMeta.v1'
/** 首次升级迁移时保留的旧存档只读备份键。 */
export const LEGACY_MIGRATION_BACKUP_KEY = 'starry.shader.document.legacy-backup.v1'

export interface ProjectChangeEvent {
  readonly type: 'put' | 'delete'
  readonly projectId: string
  readonly kind?: ProjectKind | undefined
}

type ProjectChangeListener = (event: ProjectChangeEvent) => void

/** 进程内回退镜像缓存（在 IndexedDB 不可用的极少数环境下保证当前会话完整可用）。 */
const memoryProjects = new Map<string, ProjectRecord>()
const listeners = new Set<ProjectChangeListener>()
let persistenceRequested = false

function emitChange(event: ProjectChangeEvent): void {
  for (const fn of listeners) {
    try {
      fn(event)
    } catch {
      /* 单个监听者异常不影响其他监听者 */
    }
  }
}

/** 订阅任意项目的保存或删除广播（供项目浏览器刷新列表及 `SceneRenderer` 实时同步引用项目）。 */
export function subscribeProjectChanges(listener: ProjectChangeListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 生成新的唯一项目 ID。 */
export function generateProjectId(kind: ProjectKind): string {
  const token = globalThis.crypto?.randomUUID?.()?.slice(0, 10) ?? Math.random().toString(36).slice(2, 12)
  const prefix = kind === 'scene' ? 'scn' : kind === 'aggregate' ? 'aggp' : 'shd'
  return `${prefix}_${token}`
}

/** 读取指定 ID 的完整项目记录。 */
export async function getProjectRecord(id: string): Promise<ProjectRecord | null> {
  const db = await openWorkspaceDb()
  if (db) {
    const rec = await new Promise<ProjectRecord | null>(resolve => {
      try {
        const tx = db.transaction(PROJECTS_STORE_NAME, 'readonly')
        const req = tx.objectStore(PROJECTS_STORE_NAME).get(id)
        req.onsuccess = () => resolve((req.result as ProjectRecord | undefined) ?? null)
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    if (rec) {
      memoryProjects.set(rec.id, rec)
      return rec
    }
  }
  return memoryProjects.get(id) ?? null
}

/** 列出全部项目完整记录（按 `updatedAt` 降序排列）。 */
export async function listAllProjectRecords(): Promise<ProjectRecord[]> {
  const db = await openWorkspaceDb()
  if (db) {
    const all = await new Promise<ProjectRecord[]>(resolve => {
      try {
        const tx = db.transaction(PROJECTS_STORE_NAME, 'readonly')
        const req = tx.objectStore(PROJECTS_STORE_NAME).getAll()
        req.onsuccess = () => resolve((req.result as ProjectRecord[] | undefined) ?? [])
        req.onerror = () => resolve([])
      } catch {
        resolve([])
      }
    })
    if (all.length > 0 || memoryProjects.size === 0) {
      for (const r of all) memoryProjects.set(r.id, r)
      return all.sort((a, b) => b.updatedAt - a.updatedAt)
    }
  }
  return [...memoryProjects.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 列出全部项目轻量摘要（供项目浏览器与场景着色器选择器使用）。 */
export async function listProjectSummaries(kindFilter?: ProjectKind): Promise<ProjectSummary[]> {
  const all = await listAllProjectRecords()
  return all
    .filter(r => (kindFilter ? r.kind === kindFilter : true))
    .map(r => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      schemaVersion: r.schemaVersion,
      ...(r.thumbnail ? { thumbnail: r.thumbnail } : {}),
    }))
}

/** 保存或更新一条项目记录，广播变更并在达到 2 个及以上项目时申请持久化存储配额。 */
export async function putProjectRecord(record: ProjectRecord): Promise<void> {
  const normalized: ProjectRecord = {
    id: record.id,
    kind: record.kind,
    name: record.name,
    createdAt: record.createdAt || Date.now(),
    updatedAt: record.updatedAt || Date.now(),
    schemaVersion: record.schemaVersion || DOCUMENT_SCHEMA_VERSION,
    payload: record.payload,
    ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
  }
  memoryProjects.set(normalized.id, normalized)

  const db = await openWorkspaceDb()
  if (db) {
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(PROJECTS_STORE_NAME, 'readwrite')
        tx.objectStore(PROJECTS_STORE_NAME).put(normalized)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  emitChange({ type: 'put', projectId: normalized.id, kind: normalized.kind })

  // 首次创建第二个项目时自动向浏览器申请 storage.persist()
  if (!persistenceRequested && memoryProjects.size >= 2) {
    persistenceRequested = true
    void requestPersistentStorage()
  }
}

/** 更新项目缩略图（不改变 `updatedAt` 排序）。 */
export async function updateProjectThumbnail(id: string, thumbnail: Blob): Promise<void> {
  const existing = await getProjectRecord(id)
  if (!existing) return
  await putProjectRecord({ ...existing, thumbnail })
}

/** 重命名项目（同步修改 `payload` JSON 中的 `name` 字段）。 */
export async function renameProjectRecord(id: string, nextName: string): Promise<ProjectRecord | null> {
  const existing = await getProjectRecord(id)
  if (!existing) return null
  const cleanName = nextName.trim().slice(0, 60)
  if (!cleanName) return existing
  let nextPayload = existing.payload
  try {
    const parsed = JSON.parse(existing.payload) as Record<string, unknown>
    if (parsed && typeof parsed === 'object') {
      parsed.name = cleanName
      nextPayload = JSON.stringify(parsed)
    }
  } catch {
    /* 保留原 payload */
  }
  const updated: ProjectRecord = {
    ...existing,
    name: cleanName,
    payload: nextPayload,
    updatedAt: Date.now(),
  }
  await putProjectRecord(updated)
  return updated
}

/** 复制指定项目为一份全新独立项目。 */
export async function duplicateProjectRecord(id: string): Promise<ProjectRecord | null> {
  const existing = await getProjectRecord(id)
  if (!existing) return null
  const now = Date.now()
  const copyName = `${existing.name.slice(0, 54)} 副本`
  let nextPayload = existing.payload
  try {
    const parsed = JSON.parse(existing.payload) as Record<string, unknown>
    if (parsed && typeof parsed === 'object') {
      parsed.name = copyName
      nextPayload = JSON.stringify(parsed)
    }
  } catch {
    /* 保留原 payload */
  }
  const created: ProjectRecord = {
    id: generateProjectId(existing.kind),
    kind: existing.kind,
    name: copyName,
    createdAt: now,
    updatedAt: now,
    schemaVersion: existing.schemaVersion,
    payload: nextPayload,
    ...(existing.thumbnail ? { thumbnail: existing.thumbnail } : {}),
  }
  await putProjectRecord(created)
  return created
}

/** 删除指定项目并广播删除事件。 */
export async function deleteProjectRecord(id: string): Promise<void> {
  const existing = memoryProjects.get(id)
  memoryProjects.delete(id)
  const db = await openWorkspaceDb()
  if (db) {
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(PROJECTS_STORE_NAME, 'readwrite')
        tx.objectStore(PROJECTS_STORE_NAME).delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }
  emitChange({ type: 'delete', projectId: id, kind: existing?.kind })
}

/** 查找引用了指定着色器项目 ID 的所有场景项目摘要（供删除前二次确认弹窗使用）。 */
export async function findScenesReferencingProject(projectId: string): Promise<ProjectSummary[]> {
  const all = await listAllProjectRecords()
  const hits: ProjectSummary[] = []
  for (const rec of all) {
    if (rec.kind !== 'scene') continue
    try {
      const parsed = JSON.parse(rec.payload) as {
        shaderRefs?: readonly { projectId?: string }[]
      }
      if (Array.isArray(parsed?.shaderRefs) && parsed.shaderRefs.some(r => r?.projectId === projectId)) {
        hits.push({
          id: rec.id,
          kind: rec.kind,
          name: rec.name,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
          schemaVersion: rec.schemaVersion,
        })
      }
    } catch {
      /* 忽略损坏的场景 JSON */
    }
  }
  return hits
}

/**
 * 跨项目统一启动期垃圾回收：
 * 扫描全部已存项目，分别汇总被任意着色器项目引用的贴图 `asset:*` ID，
 * 以及被任意场景项目引用的模型 `modelBlobId`，统一回收未被引用的孤立二进制载荷。
 */
export async function runWorkspaceAssetGc(extraAssetIds: Iterable<string> = []): Promise<void> {
  const all = await listAllProjectRecords()
  const referencedAssets = new Set<string>(extraAssetIds)
  const referencedModels = new Set<string>()

  for (const rec of all) {
    try {
      const parsed = JSON.parse(rec.payload) as Record<string, unknown>
      const assets = parsed.assets
      if (assets && typeof assets === 'object' && !Array.isArray(assets)) {
        for (const key of Object.keys(assets)) {
          if (key.startsWith('asset:')) referencedAssets.add(key)
        }
      }
      if (rec.kind === 'scene') {
        const models = parsed.models
        if (Array.isArray(models)) {
          for (const m of models) {
            if (!m || typeof m !== 'object') continue
            const recModel = m as { modelBlobId?: unknown; textures?: unknown }
            if (typeof recModel.modelBlobId === 'string') {
              referencedModels.add(recModel.modelBlobId)
            }
            if (Array.isArray(recModel.textures)) {
              for (const t of recModel.textures) {
                if (t && typeof t === 'object' && typeof (t as { assetId?: unknown }).assetId === 'string') {
                  const aid = (t as { assetId: string }).assetId
                  if (aid.startsWith('asset:')) referencedAssets.add(aid)
                }
              }
            }
          }
        }
      }
    } catch {
      /* 忽略无法解析的损坏记录 */
    }
  }

  await Promise.all([
    pruneAssetBlobsOnStartup(referencedAssets, 64),
    pruneModelBlobsOnStartup(referencedModels),
  ])
}

/** 读写当前打开的编辑器项目 ID。 */
export function readCurrentProjectId(): string | null {
  try {
    return localStorage.getItem(CURRENT_PROJECT_ID_KEY)
  } catch {
    return null
  }
}

export function writeCurrentProjectId(id: string): void {
  try {
    localStorage.setItem(CURRENT_PROJECT_ID_KEY, id)
  } catch {
    /* 忽略受限存储 */
  }
}

/** 读写当前打开的场景项目 ID。 */
export function readCurrentSceneId(): string | null {
  try {
    return localStorage.getItem(CURRENT_SCENE_ID_KEY)
  } catch {
    return null
  }
}

export function writeCurrentSceneId(id: string): void {
  try {
    localStorage.setItem(CURRENT_SCENE_ID_KEY, id)
  } catch {
    /* 忽略受限存储 */
  }
}

/** 同步将当前活动项目镜像写入 `localStorage`（专供 `pagehide` 兜底，避免异步 IDB 事务未落盘）。 */
export function writeMirrorSnapshot(projectId: string, compactPayload: string, updatedAt: number): void {
  try {
    localStorage.setItem(LEGACY_DOCUMENT_STORAGE_KEY, compactPayload)
    localStorage.setItem(MIRROR_META_STORAGE_KEY, JSON.stringify({ projectId, updatedAt }))
  } catch {
    /* 超过 localStorage 限额或隐私模式时静默降级，仍由 IndexedDB 承载 */
  }
}

export function readMirrorSnapshot(): {
  projectId: string | null
  updatedAt: number
  payload: string | null
} {
  try {
    const payload = localStorage.getItem(LEGACY_DOCUMENT_STORAGE_KEY)
    const rawMeta = localStorage.getItem(MIRROR_META_STORAGE_KEY)
    if (!rawMeta) {
      return { projectId: null, updatedAt: 0, payload }
    }
    const meta = JSON.parse(rawMeta) as { projectId?: unknown; updatedAt?: unknown }
    return {
      projectId: typeof meta.projectId === 'string' ? meta.projectId : null,
      updatedAt: typeof meta.updatedAt === 'number' ? meta.updatedAt : 0,
      payload,
    }
  } catch {
    return { projectId: null, updatedAt: 0, payload: null }
  }
}
