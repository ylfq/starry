/**
 * 场景完整归档（`.starry-scene.zip`）导入导出模块。
 *
 * 归档布局：
 * - `scene.json`：带 schema `0.2.0` 的场景文档；
 * - `models/<modelBlobId>.glb`：全部场景模型原始二进制文件；
 * - `projects/<projectId>.starry.json`：全部被引用着色器项目（含内嵌 Base64 贴图）。
 *
 * 导入保证：为归档内每个着色器项目生成全新本地 projectId 并重映射 `shaderRefs`，绝不覆盖用户本地已有项目；
 * 模型按 SHA-256 去重写入 `ModelBlobStore` 并重映射 `models[].modelBlobId`。
 */

import { getAssetDataUrl, putAssetDataUrl, type SceneDocument, type TextureAssetRecord } from '../../gpu'
import { getModelBlobRecord, putModelBlob } from '../../gpu/assets/ModelBlobStore'
import { buildStoreZip, readZipEntries } from '../../gpu/export/zipStore'
import { downloadBlob, sanitizeFileStem } from '../../utils/download'
import {
  DOCUMENT_SCHEMA_VERSION,
  parseDocumentDetailed,
  serializeDocumentCompact,
  serializeDocumentWithAssets,
} from '../document/DocumentCodec'
import {
  generateProjectId,
  getProjectRecord,
  putProjectRecord,
} from '../document/ProjectStore'
import { parseSceneDocument, serializeSceneCompact, serializeScenePretty } from './SceneValidator'

/** 将当前场景、模型文件与全部被引用着色器打包下载为 `.starry-scene.zip`。 */
export async function exportSceneArchiveZip(scene: SceneDocument): Promise<{
  readonly exportedModels: number
  readonly exportedShaders: number
  readonly missingModels: number
  readonly missingShaders: number
}> {
  const encoder = new TextEncoder()
  const entries: { name: string; data: Uint8Array }[] = []

  let sceneForExport: SceneDocument = scene
  if (scene.assets && Object.keys(scene.assets).length > 0) {
    const inlinedAssets: Record<string, TextureAssetRecord> = {}
    for (const [id, rec] of Object.entries(scene.assets)) {
      const dataUrl = rec.dataUrl ?? (await getAssetDataUrl(id))
      inlinedAssets[id] = {
        name: rec.name,
        ...(rec.width !== undefined ? { width: rec.width } : {}),
        ...(rec.height !== undefined ? { height: rec.height } : {}),
        ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
        ...(dataUrl ? { dataUrl } : {}),
      }
    }
    sceneForExport = { ...scene, assets: inlinedAssets }
  }

  entries.push({
    name: 'scene.json',
    data: encoder.encode(serializeScenePretty(sceneForExport)),
  })

  // 打包模型二进制（按 modelBlobId 去重）
  const seenModelBlobs = new Set<string>()
  let exportedModels = 0
  let missingModels = 0
  for (const model of scene.models) {
    if (seenModelBlobs.has(model.modelBlobId)) continue
    seenModelBlobs.add(model.modelBlobId)
    const rec = await getModelBlobRecord(model.modelBlobId)
    if (!rec) {
      missingModels++
      continue
    }
    const ext = rec.name.toLowerCase().endsWith('.gltf') ? '.gltf' : '.glb'
    const bytes = new Uint8Array(await rec.blob.arrayBuffer())
    entries.push({
      name: `models/${model.modelBlobId}${ext}`,
      data: bytes,
    })
    exportedModels++
  }

  // 打包被引用的着色器项目（含内嵌贴图）
  const seenProjects = new Set<string>()
  let exportedShaders = 0
  let missingShaders = 0
  for (const ref of scene.shaderRefs) {
    if (seenProjects.has(ref.projectId)) continue
    seenProjects.add(ref.projectId)
    const rec = await getProjectRecord(ref.projectId)
    if (!rec || rec.kind !== 'shader') {
      missingShaders++
      continue
    }
    const parsed = parseDocumentDetailed(rec.payload)
    if (!parsed.ok) {
      missingShaders++
      continue
    }
    const jsonWithAssets = await serializeDocumentWithAssets(parsed.document)
    entries.push({
      name: `projects/${ref.projectId}.starry.json`,
      data: encoder.encode(jsonWithAssets),
    })
    exportedShaders++
  }

  const zipBlob = buildStoreZip(entries)
  downloadBlob(zipBlob, `${sanitizeFileStem(scene.name)}.starry-scene.zip`)

  return { exportedModels, exportedShaders, missingModels, missingShaders }
}

/** 导入 `.starry-scene.zip` 归档：自动为全部项目生成新 ID 并重映射引用，返回新建的场景项目 ID。 */
export async function importSceneArchiveZip(file: File): Promise<{
  readonly sceneProjectId: string
  readonly sceneName: string
  readonly importedModels: number
  readonly importedShaders: number
}> {
  const entries = await readZipEntries(await file.arrayBuffer())
  const sceneRaw = entries.get('scene.json')
  if (!sceneRaw) {
    throw new Error('归档中缺少 scene.json 文件')
  }

  const sceneParsed = parseSceneDocument(new TextDecoder().decode(sceneRaw))
  if (!sceneParsed.ok) {
    throw new Error(`场景校验失败：${sceneParsed.error}`)
  }
  const scene = sceneParsed.scene

  // 1. 导入每个被引用的着色器项目并分配全新的本地 projectId（绝不覆盖已有项目）
  const projectIdMap = new Map<string, string>()
  let importedShaders = 0
  for (const ref of scene.shaderRefs) {
    if (projectIdMap.has(ref.projectId)) continue
    const rawProjectBytes = entries.get(`projects/${ref.projectId}.starry.json`)
    if (!rawProjectBytes) continue
    const text = new TextDecoder().decode(rawProjectBytes)
    const docRes = parseDocumentDetailed(text)
    if (!docRes.ok) {
      throw new Error(`归档内着色器项目「${ref.projectId}」校验失败：${docRes.error}`)
    }
    if (docRes.document.mode === 'aggregate') {
      throw new Error(`归档内引用的项目「${docRes.document.name}」不是着色器项目`)
    }
    const newProjectId = generateProjectId('shader')
    const now = Date.now()
    await putProjectRecord({
      id: newProjectId,
      kind: 'shader',
      name: docRes.document.name,
      createdAt: now,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: serializeDocumentCompact(docRes.document),
    })
    projectIdMap.set(ref.projectId, newProjectId)
    importedShaders++
  }

  // 2. 导入每个模型二进制并按 sha256 去重重映射 modelBlobId
  const modelBlobIdMap = new Map<string, string>()
  let importedModels = 0
  for (const model of scene.models) {
    if (modelBlobIdMap.has(model.modelBlobId)) continue
    const glbBytes = entries.get(`models/${model.modelBlobId}.glb`)
    const gltfBytes = entries.get(`models/${model.modelBlobId}.gltf`)
    const bytes = glbBytes ?? gltfBytes
    if (!bytes) continue
    const ext = glbBytes ? '.glb' : '.gltf'
    const mime = glbBytes ? 'model/gltf-binary' : 'model/gltf+json'
    const stored = await putModelBlob(`${model.name}${ext}`, new Blob([bytes as BlobPart], { type: mime }))
    modelBlobIdMap.set(model.modelBlobId, stored.id)
    importedModels++
  }

  // 2.5 将场景内嵌贴图覆盖资产写入 IndexedDB 并剥离 dataUrl
  let cleanSceneAssets: Record<string, TextureAssetRecord> | undefined
  if (scene.assets && Object.keys(scene.assets).length > 0) {
    cleanSceneAssets = {}
    for (const [id, rec] of Object.entries(scene.assets)) {
      if (rec.dataUrl) {
        await putAssetDataUrl(id, rec.dataUrl)
      }
      cleanSceneAssets[id] = {
        name: rec.name,
        ...(rec.width !== undefined ? { width: rec.width } : {}),
        ...(rec.height !== undefined ? { height: rec.height } : {}),
        ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
      }
    }
  }

  // 3. 重映射场景文档中的项目引用与模型 Blob 引用，创建全新场景项目
  const remappedScene: SceneDocument = {
    ...scene,
    ...(cleanSceneAssets ? { assets: cleanSceneAssets } : {}),
    models: scene.models.map(m => ({
      ...m,
      modelBlobId: modelBlobIdMap.get(m.modelBlobId) ?? m.modelBlobId,
    })),
    shaderRefs: scene.shaderRefs.map(r => ({
      ...r,
      projectId: projectIdMap.get(r.projectId) ?? r.projectId,
    })),
  }

  const now = Date.now()
  const sceneProjectId = generateProjectId('scene')
  await putProjectRecord({
    id: sceneProjectId,
    kind: 'scene',
    name: remappedScene.name,
    createdAt: now,
    updatedAt: now,
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    payload: serializeSceneCompact(remappedScene),
  })

  return {
    sceneProjectId,
    sceneName: remappedScene.name,
    importedModels,
    importedShaders,
  }
}
