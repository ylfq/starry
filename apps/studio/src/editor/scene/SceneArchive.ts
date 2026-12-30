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

import {
  disposeParsedModelAsset,
  getAssetDataUrl,
  makeModelTextureAssetId,
  parseModelBlob,
  putAssetBlob,
  putAssetDataUrl,
  type SceneDocument,
  type SceneUniformOverride,
  type TextureAssetRecord,
} from '../../gpu'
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

function remapOverrideMap(
  raw: Readonly<Record<string, SceneUniformOverride>> | undefined,
  assetIdMap: ReadonlyMap<string, string>,
): Record<string, SceneUniformOverride> | undefined {
  if (!raw) return undefined
  const entries = Object.entries(raw)
  if (entries.length === 0) return undefined
  const out: Record<string, SceneUniformOverride> = {}
  for (const [uid, ov] of entries) {
    const nextVal =
      typeof ov.value === 'string' && assetIdMap.has(ov.value)
        ? assetIdMap.get(ov.value)!
        : Array.isArray(ov.value)
          ? [...ov.value]
          : ov.value
    out[uid] = {
      value: nextVal,
      ...(ov.colorSpace !== undefined ? { colorSpace: ov.colorSpace } : {}),
      ...(ov.wrap !== undefined ? { wrap: ov.wrap } : {}),
      ...(ov.filter !== undefined ? { filter: ov.filter } : {}),
    }
  }
  return out
}

/** 将当前场景、模型文件与全部被引用着色器打包下载为 `.starry-scene.zip`。 */
export async function exportSceneArchiveZip(scene: SceneDocument): Promise<{
  readonly exportedModels: number
  readonly exportedShaders: number
  readonly missingModels: number
  readonly missingShaders: number
}> {
  const encoder = new TextEncoder()
  const modelEntries: { name: string; data: Uint8Array }[] = []

  // 先打包模型二进制（按 modelBlobId 去重），以便已打包模型的内嵌贴图免于在 scene.json 中重复 Base64 膨胀
  const seenModelBlobs = new Set<string>()
  const exportedModelBlobIds = new Set<string>()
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
    modelEntries.push({
      name: `models/${model.modelBlobId}${ext}`,
      data: bytes,
    })
    exportedModelBlobIds.add(model.modelBlobId)
    exportedModels++
  }

  const packedModelAssetIds = new Set<string>()
  for (const model of scene.models) {
    if (!exportedModelBlobIds.has(model.modelBlobId)) continue
    for (const tex of model.textures ?? []) {
      packedModelAssetIds.add(tex.assetId)
    }
  }

  let sceneForExport: SceneDocument = scene
  if (scene.assets && Object.keys(scene.assets).length > 0) {
    const inlinedAssets: Record<string, TextureAssetRecord> = {}
    for (const [id, rec] of Object.entries(scene.assets)) {
      const skipInline = packedModelAssetIds.has(id)
      const dataUrl = skipInline ? undefined : (rec.dataUrl ?? (await getAssetDataUrl(id)))
      inlinedAssets[id] = {
        name: rec.name,
        ...(rec.width !== undefined ? { width: rec.width } : {}),
        ...(rec.height !== undefined ? { height: rec.height } : {}),
        ...(rec.layers !== undefined ? { layers: rec.layers } : {}),
        ...(rec.flipY !== undefined ? { flipY: rec.flipY } : {}),
        ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
        ...(dataUrl ? { dataUrl } : {}),
      }
    }
    sceneForExport = { ...scene, assets: inlinedAssets }
  }

  const entries: { name: string; data: Uint8Array }[] = [
    {
      name: 'scene.json',
      data: encoder.encode(serializeScenePretty(sceneForExport)),
    },
    ...modelEntries,
  ]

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

/** 导入 `.starry-scene.zip` 归档：自动为全部项目生成新 ID 并重映射引用与模型内置贴图，返回新建的场景项目 ID。 */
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

  // 2. 导入每个模型二进制并按 sha256 去重重映射 modelBlobId，同时还原其内嵌贴图至 AssetBlobStore
  const modelBlobIdMap = new Map<string, string>()
  const importedModelBlobs = new Map<string, { blob: Blob; filename: string; newId: string }>()
  let importedModels = 0
  for (const model of scene.models) {
    if (modelBlobIdMap.has(model.modelBlobId)) continue
    const glbBytes = entries.get(`models/${model.modelBlobId}.glb`)
    const gltfBytes = entries.get(`models/${model.modelBlobId}.gltf`)
    const bytes = glbBytes ?? gltfBytes
    if (!bytes) continue
    const ext = glbBytes ? '.glb' : '.gltf'
    const mime = glbBytes ? 'model/gltf-binary' : 'model/gltf+json'
    const filename = `${model.name}${ext}`
    const modelBlob = new Blob([bytes as BlobPart], { type: mime })
    const stored = await putModelBlob(filename, modelBlob)
    modelBlobIdMap.set(model.modelBlobId, stored.id)
    importedModelBlobs.set(model.modelBlobId, { blob: modelBlob, filename, newId: stored.id })
    importedModels++
  }

  const assetIdMap = new Map<string, string>()
  const parsedTexturesByOldBlobId = new Map<string, Map<string, Blob>>()
  for (const model of scene.models) {
    if (!model.textures || model.textures.length === 0) continue
    const imported = importedModelBlobs.get(model.modelBlobId)
    if (!imported) continue
    let texBySource = parsedTexturesByOldBlobId.get(model.modelBlobId)
    if (!texBySource) {
      texBySource = new Map()
      try {
        const parsedModel = await parseModelBlob(imported.blob, imported.filename)
        try {
          for (const tex of parsedModel.textures) {
            texBySource.set(tex.sourceKey, tex.blob)
          }
        } finally {
          disposeParsedModelAsset(parsedModel)
        }
      } catch {
        /* 模型若损坏则跳过贴图预提取，加载阶段仍会报诊断 */
      }
      parsedTexturesByOldBlobId.set(model.modelBlobId, texBySource)
    }
    for (const texEntry of model.textures) {
      const nextAssetId = makeModelTextureAssetId(imported.newId, texEntry.sourceKey)
      assetIdMap.set(texEntry.assetId, nextAssetId)
      const blob = texBySource.get(texEntry.sourceKey)
      if (blob) {
        await putAssetBlob(nextAssetId, blob)
      }
    }
  }

  // 2.5 将场景内嵌贴图覆盖资产写入 IndexedDB 并剥离 dataUrl（同时应用模型贴图 assetId 重映射）
  let cleanSceneAssets: Record<string, TextureAssetRecord> | undefined
  if (scene.assets && Object.keys(scene.assets).length > 0) {
    cleanSceneAssets = {}
    for (const [id, rec] of Object.entries(scene.assets)) {
      const mappedId = assetIdMap.get(id) ?? id
      if (rec.dataUrl) {
        await putAssetDataUrl(mappedId, rec.dataUrl)
      }
      cleanSceneAssets[mappedId] = {
        name: rec.name,
        ...(rec.width !== undefined ? { width: rec.width } : {}),
        ...(rec.height !== undefined ? { height: rec.height } : {}),
        ...(rec.layers !== undefined ? { layers: rec.layers } : {}),
        ...(rec.flipY !== undefined ? { flipY: rec.flipY } : {}),
        ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
      }
    }
  }

  // 3. 重映射场景文档中的项目引用、模型 Blob 引用与贴图资产引用，创建全新场景项目
  const remappedSlotUniformOverrides = scene.slotUniformOverrides
    ? (() => {
        const out: Record<string, Record<string, SceneUniformOverride>> = {}
        for (const [sKey, mapVal] of Object.entries(scene.slotUniformOverrides)) {
          const remapped = remapOverrideMap(mapVal, assetIdMap)
          if (remapped) out[sKey] = remapped
        }
        return Object.keys(out).length > 0 ? out : undefined
      })()
    : undefined

  const remappedScene: SceneDocument = {
    ...scene,
    ...(cleanSceneAssets ? { assets: cleanSceneAssets } : {}),
    models: scene.models.map(m => ({
      ...m,
      modelBlobId: modelBlobIdMap.get(m.modelBlobId) ?? m.modelBlobId,
      ...(m.textures !== undefined
        ? {
            textures: m.textures.map(t => ({
              ...t,
              assetId: assetIdMap.get(t.assetId) ?? t.assetId,
            })),
          }
        : {}),
    })),
    shaderRefs: scene.shaderRefs.map(r => {
      const remappedOv = remapOverrideMap(r.uniformOverrides, assetIdMap)
      return {
        ...r,
        projectId: projectIdMap.get(r.projectId) ?? r.projectId,
        ...(remappedOv ? { uniformOverrides: remappedOv } : {}),
      }
    }),
    ...(remappedSlotUniformOverrides ? { slotUniformOverrides: remappedSlotUniformOverrides } : {}),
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
