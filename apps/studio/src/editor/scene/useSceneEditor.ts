/**
 * 3D 预览场景编辑器状态、场景专属撤销栈、模型导入、着色器引用管理与工作台实时联动组合式函数。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  DEFAULT_TEXTURE_COLOR_SPACE,
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_UNIFORM_ASSET,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureAssetFor,
  defaultTextureColorSpaceFor,
  isTextureUniformType,
  type MaterialUniformDef,
  type MaterialUniformValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import {
  createDefaultSceneCamera,
  createEmptySceneDocument,
  DEFAULT_MODEL_ANIMATION_STATE,
  makeModelTextureAssetId,
  matchSlotTexturesToUniforms,
  meshOverrideKey,
  parseModelBlob,
  putAssetBlob,
  putAssetDataUrl,
  resolveModelAnimationState,
  SCENE_REF_COLOR_PRESETS,
  SceneRenderer,
  slotAssignmentKey,
  type ExtractedModelTexture,
  type GPUService,
  type SceneCameraState,
  type SceneDocument,
  type SceneModelAnimationState,
  type SceneModelEntry,
  type SceneModelTextureEntry,
  type SceneSelection,
  type SceneShaderOutputTarget,
  type SceneShaderRef,
  type SceneTransform,
  type SceneUniformOverride,
  type TextureAssetRecord,
  type ToneMappingMode,
} from '../../gpu'
import { putModelBlob } from '../../gpu/assets/ModelBlobStore'
import {
  DOCUMENT_SCHEMA_VERSION,
  parseDocumentDetailed,
  serializeDocumentCompact,
  type DocumentState,
} from '../document/DocumentCodec'
import { MAX_SCENE_ASSETS } from '../document/DocumentLimits'
import {
  generateProjectId,
  getProjectRecord,
  listProjectSummaries,
  putProjectRecord,
  readCurrentSceneId,
  subscribeProjectChanges,
  writeCurrentSceneId,
  type ProjectSummary,
} from '../document/ProjectStore'
import { makeShortUid } from '../state/helpers'
import { exportSceneArchiveZip, importSceneArchiveZip } from './SceneArchive'
import { parseSceneDocument, serializeSceneCompact } from './SceneValidator'

const SCENE_HISTORY_LIMIT = 60

interface SceneHistoryBucket {
  history: string[]
  future: string[]
}

/** 当用户从场景 S 跳转编辑着色器项目 P 时记录的上下文（用于面包屑与工作台「场景」预览形态）。 */
export interface ActiveSceneContext {
  readonly sceneId: string
  readonly sceneName: string
  readonly refId: string
  readonly projectId: string
}

export interface UseSceneEditorDeps {
  readonly gpu: GPUService
  readonly envIntensity: Ref<number>
  readonly toneMapping: Ref<ToneMappingMode>
  readonly exposure: Ref<number>
  readonly notify: (message: string) => void
}

/** 封装完整的场景编辑状态、多运行时 `SceneRenderer` 编排与工作台往返联动。 */
export function useSceneEditor({
  gpu,
  envIntensity,
  toneMapping,
  exposure,
  notify,
}: UseSceneEditorDeps) {
  const renderer = new SceneRenderer(gpu.ctx)

  const currentSceneId = ref<string | null>(null)
  const currentCreatedAt = ref<number>(Date.now())
  const sceneDoc = ref<SceneDocument>(createEmptySceneDocument())
  /** 未打开场景主视图时从本地工作区惰性读取的轻量场景快照（供着色器工作台直接引用场景模型贴图，不触发重型模型解析）。 */
  const peekedSceneDoc = ref<SceneDocument | null>(null)
  const selection = ref<SceneSelection>(null)
  const sceneContext = ref<ActiveSceneContext | null>(null)
  const saveStatus = ref('已保存到本地')
  const importingModel = ref(false)
  const importingStatusText = ref('')

  /** 项目摘要映射（用于展示引用着色器项目的名称、判断项目是否缺失以及筛选可添加的着色器项目）。 */
  const shaderProjects = ref<ProjectSummary[]>([])
  const sceneProjects = ref<ProjectSummary[]>([])

  /** 按场景 ID 独立保存的内存撤销栈。 */
  const historyBuckets = new Map<string, SceneHistoryBucket>()
  const historyTick = ref(0)
  let transactionKey = ''
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let suppressAutoSave = false
  let unsubProjects: (() => void) | null = null

  function bucketOf(id: string): SceneHistoryBucket {
    let b = historyBuckets.get(id)
    if (!b) {
      b = { history: [], future: [] }
      historyBuckets.set(id, b)
    }
    return b
  }

  const canUndo = computed(() => {
    void historyTick.value
    return currentSceneId.value ? bucketOf(currentSceneId.value).history.length > 0 : false
  })
  const canRedo = computed(() => {
    void historyTick.value
    return currentSceneId.value ? bucketOf(currentSceneId.value).future.length > 0 : false
  })

  const shaderProjectById = computed(() => {
    const map = new Map<string, ProjectSummary>()
    for (const p of shaderProjects.value) map.set(p.id, p)
    return map
  })

  /** 供着色器工作台访问当前活动（或最近打开）场景文档，便于直接选用已导入模型的内置贴图。 */
  const availableSceneDoc = computed<SceneDocument>(() =>
    currentSceneId.value ? sceneDoc.value : (peekedSceneDoc.value ?? sceneDoc.value),
  )

  /** 轻量读取最近打开的场景文档元数据（仅 JSON，不触发 WebGPU 或 GLB 几何解析），供设计台随时列出模型贴图。 */
  async function loadAvailableSceneTexturesMeta(): Promise<void> {
    if (currentSceneId.value) return
    const preferred = readCurrentSceneId()
    const targetId = preferred || (await listProjectSummaries('scene'))[0]?.id
    if (!targetId) {
      peekedSceneDoc.value = null
      return
    }
    const rec = await getProjectRecord(targetId)
    if (!rec || rec.kind !== 'scene') return
    const parsed = parseSceneDocument(rec.payload)
    if (parsed.ok) {
      peekedSceneDoc.value = parsed.scene
    }
  }

  async function refreshProjectLists(): Promise<void> {
    const [shaders, scenes] = await Promise.all([
      listProjectSummaries('shader'),
      listProjectSummaries('scene'),
    ])
    shaderProjects.value = shaders
    sceneProjects.value = scenes
  }

  /** 将从 glTF/GLB 提取的贴图写入 `AssetBlobStore` 并构建受容量上限约束的文档资产元数据与模型贴图条目。 */
  async function persistExtractedModelTextures(
    modelBlobId: string,
    extracted: readonly ExtractedModelTexture[],
    existingAssets: Readonly<Record<string, TextureAssetRecord>> | undefined,
  ): Promise<{
    readonly entries: SceneModelTextureEntry[]
    readonly assetRecords: Record<string, TextureAssetRecord>
    readonly skippedCount: number
  }> {
    const entries: SceneModelTextureEntry[] = []
    const assetRecords: Record<string, TextureAssetRecord> = {}
    const existingKeys = new Set(Object.keys(existingAssets ?? {}))
    let totalAssetSlots = existingKeys.size
    let skippedCount = 0

    for (const tex of extracted) {
      const assetId = makeModelTextureAssetId(modelBlobId, tex.sourceKey)
      const alreadyRegistered = existingKeys.has(assetId) || Object.hasOwn(assetRecords, assetId)
      if (!alreadyRegistered && totalAssetSlots >= MAX_SCENE_ASSETS) {
        skippedCount++
        continue
      }
      await putAssetBlob(assetId, tex.blob)
      if (!alreadyRegistered) {
        totalAssetSlots++
      }
      assetRecords[assetId] = {
        name: tex.name,
        ...(tex.width !== undefined ? { width: tex.width } : {}),
        ...(tex.height !== undefined ? { height: tex.height } : {}),
        flipY: false,
      }
      entries.push({
        assetId,
        sourceKey: tex.sourceKey,
        name: tex.name,
        ...(tex.width !== undefined ? { width: tex.width } : {}),
        ...(tex.height !== undefined ? { height: tex.height } : {}),
        colorSpace: tex.colorSpace,
        wrap: tex.wrap,
        filter: tex.filter,
        usages: tex.usages.map(u => ({ ...u })),
      })
    }

    return { entries, assetRecords, skippedCount }
  }

  // 对旧版场景中尚未保存 `textures` 字段的模型，在加载 `.glb` 时静默补全贴图缓存与元数据（不污染撤销栈）
  renderer.setLegacyModelTexturesHandler((modelId, modelBlobId, extracted) => {
    void (async () => {
      const target = sceneDoc.value.models.find(m => m.id === modelId && m.modelBlobId === modelBlobId)
      if (!target || target.textures !== undefined || extracted.length === 0) return
      const persisted = await persistExtractedModelTextures(modelBlobId, extracted, sceneDoc.value.assets)
      const latest = sceneDoc.value.models.find(m => m.id === modelId && m.modelBlobId === modelBlobId)
      if (!latest || latest.textures !== undefined) return
      if (Object.keys(persisted.assetRecords).length > 0) {
        sceneDoc.value.assets ??= {}
        for (const [id, rec] of Object.entries(persisted.assetRecords)) {
          sceneDoc.value.assets[id] = rec
        }
      }
      latest.textures = persisted.entries
    })()
  })

  // 注册着色器加载器（过滤掉非 shader 项目并做严格校验）
  renderer.setShaderLoader(async projectId => {
    const rec = await getProjectRecord(projectId)
    if (!rec) return { ok: false, reason: '引用的着色器项目已删除' }
    if (rec.kind !== 'shader') return { ok: false, reason: '不支持在场景中引用自定义节点项目' }
    const parsed = parseDocumentDetailed(rec.payload)
    if (!parsed.ok) return { ok: false, reason: `着色器校验失败：${parsed.error}` }
    return {
      ok: true,
      payload: {
        graph: parsed.document.graph,
        uniforms: parsed.document.uniforms,
        attributes: parsed.document.attributes,
        aggregates: parsed.document.aggregates,
      },
      assets: parsed.document.assets,
    }
  })

  watch(envIntensity, val => renderer.setEnvIntensity(val), { immediate: true })
  watch(toneMapping, mode => renderer.setToneMapping(mode), { immediate: true })
  watch(exposure, val => renderer.setExposure(val), { immediate: true })

  function endTransaction(): void {
    transactionKey = ''
  }

  function remember(key = ''): void {
    const id = currentSceneId.value
    if (!id) return
    if (key && key === transactionKey) return
    const bucket = bucketOf(id)
    const snap = JSON.stringify(sceneDoc.value)
    if (bucket.history.at(-1) !== snap) {
      bucket.history.push(snap)
      if (bucket.history.length > SCENE_HISTORY_LIMIT) bucket.history.shift()
    }
    bucket.future = []
    transactionKey = key
    historyTick.value++
  }

  function undo(): void {
    const id = currentSceneId.value
    if (!id) return
    const bucket = bucketOf(id)
    const snap = bucket.history.pop()
    if (!snap) return
    endTransaction()
    bucket.future.push(JSON.stringify(sceneDoc.value))
    sceneDoc.value = JSON.parse(snap) as SceneDocument
    renderer.syncSceneDocument(sceneDoc.value)
    historyTick.value++
  }

  function redo(): void {
    const id = currentSceneId.value
    if (!id) return
    const bucket = bucketOf(id)
    const snap = bucket.future.pop()
    if (!snap) return
    endTransaction()
    bucket.history.push(JSON.stringify(sceneDoc.value))
    sceneDoc.value = JSON.parse(snap) as SceneDocument
    renderer.syncSceneDocument(sceneDoc.value)
    historyTick.value++
  }

  async function persistSceneNow(): Promise<void> {
    clearTimeout(saveTimer)
    const id = currentSceneId.value
    if (!id) return
    const doc = sceneDoc.value
    const now = Date.now()
    writeCurrentSceneId(id)
    saveStatus.value = '已保存到本地'
    await putProjectRecord({
      id,
      kind: 'scene',
      name: doc.name,
      createdAt: currentCreatedAt.value,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: serializeSceneCompact(doc),
    })
  }

  function schedulePersist(): void {
    saveStatus.value = '保存中…'
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void persistSceneNow()
    }, 320)
  }

  watch(
    sceneDoc,
    () => {
      if (suppressAutoSave) {
        suppressAutoSave = false
        return
      }
      if (!currentSceneId.value) return
      renderer.syncSceneDocument(sceneDoc.value)
      if (sceneContext.value && sceneContext.value.sceneId === currentSceneId.value) {
        sceneContext.value = { ...sceneContext.value, sceneName: sceneDoc.value.name }
      }
      schedulePersist()
    },
    { deep: true },
  )

  watch(selection, sel => {
    renderer.setSelection(sel)
  })

  /** 打开指定场景项目 ID；若不存在则自动加载最近场景或新建一份空白场景。 */
  async function openSceneById(sceneId: string): Promise<boolean> {
    if (currentSceneId.value && currentSceneId.value !== sceneId) {
      await persistSceneNow()
    }
    const rec = await getProjectRecord(sceneId)
    if (!rec || rec.kind !== 'scene') return false
    const parsed = parseSceneDocument(rec.payload)
    if (!parsed.ok) {
      notify(`场景「${rec.name}」校验未通过：${parsed.error}`)
      return false
    }
    suppressAutoSave = true
    currentSceneId.value = rec.id
    currentCreatedAt.value = rec.createdAt
    sceneDoc.value = parsed.scene
    peekedSceneDoc.value = null
    selection.value = null
    endTransaction()
    writeCurrentSceneId(rec.id)
    renderer.syncSceneDocument(parsed.scene, { syncCamera: true })
    historyTick.value++
    await refreshProjectLists()
    return true
  }

  /** 新建一份空白场景项目并打开。 */
  async function createNewScene(name = '新建预览场景'): Promise<string> {
    if (currentSceneId.value) {
      await persistSceneNow()
    }
    const now = Date.now()
    const newId = generateProjectId('scene')
    const fresh = createEmptySceneDocument(name)
    await putProjectRecord({
      id: newId,
      kind: 'scene',
      name: fresh.name,
      createdAt: now,
      updatedAt: now,
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      payload: serializeSceneCompact(fresh),
    })
    suppressAutoSave = true
    currentSceneId.value = newId
    currentCreatedAt.value = now
    sceneDoc.value = fresh
    selection.value = null
    endTransaction()
    writeCurrentSceneId(newId)
    renderer.syncSceneDocument(fresh, { syncCamera: true })
    historyTick.value++
    await refreshProjectLists()
    return newId
  }

  /** 确保进入 `#scene` 视图时已打开一个有效场景（优先恢复上次场景，否则打开最新场景，若无则新建）。 */
  async function ensureActiveScene(): Promise<void> {
    await refreshProjectLists()
    if (currentSceneId.value) {
      const stillExists = await getProjectRecord(currentSceneId.value)
      if (stillExists && stillExists.kind === 'scene') return
    }
    const preferred = readCurrentSceneId()
    if (preferred && (await openSceneById(preferred))) return
    const first = sceneProjects.value[0]
    if (first && (await openSceneById(first.id))) return
    await createNewScene('预览场景 1')
  }

  function renameScene(nextName: string): void {
    const clean = nextName.trim().slice(0, 60)
    if (!clean || clean === sceneDoc.value.name) return
    remember()
    sceneDoc.value.name = clean
  }

  /** 导入 `.glb` 或自包含 `.gltf` 模型文件，执行预处理并保留其中贴图写入本地工作区与场景文档。 */
  async function importModelFile(file: File): Promise<SceneModelEntry | null> {
    importingModel.value = true
    importingStatusText.value = `正在解析模型「${file.name}」、提取贴图并生成 MikkTSpace 切线…`
    try {
      const parsed = await parseModelBlob(file, file.name)
      importingStatusText.value =
        parsed.textures.length > 0
          ? `正在保存模型与 ${parsed.textures.length} 张内置贴图到本地工作区…`
          : '正在保存模型到本地工作区…'
      const stored = await putModelBlob(file.name, file)

      const persistedTextures =
        parsed.textures.length > 0
          ? await persistExtractedModelTextures(stored.id, parsed.textures, sceneDoc.value.assets)
          : { entries: [] as SceneModelTextureEntry[], assetRecords: {} as Record<string, TextureAssetRecord>, skippedCount: 0 }

      const displayName = file.name.replace(/\.(glb|gltf)$/i, '').slice(0, 60) || '未命名模型'
      const entry: SceneModelEntry = {
        id: makeShortUid('model'),
        modelBlobId: stored.id,
        name: displayName,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        normalize: true,
        slots: parsed.slots,
        meshes: parsed.meshes,
        textures: persistedTextures.entries,
        visible: true,
        ...(parsed.animationClips.length > 0
          ? { animation: { ...DEFAULT_MODEL_ANIMATION_STATE } }
          : {}),
      }

      remember()
      if (Object.keys(persistedTextures.assetRecords).length > 0) {
        sceneDoc.value.assets ??= {}
        for (const [assetId, rec] of Object.entries(persistedTextures.assetRecords)) {
          sceneDoc.value.assets[assetId] = rec
        }
      }
      sceneDoc.value.models.push(entry)
      renderer.registerParsedModel(entry, parsed)
      selection.value = { kind: 'model', modelId: entry.id }

      const warnCount = parsed.diagnostics.length
      const animPart =
        parsed.animationClips.length > 0 ? `，${parsed.animationClips.length} 段动画` : ''
      const texPart =
        persistedTextures.entries.length > 0
          ? persistedTextures.skippedCount > 0
            ? `，保留 ${persistedTextures.entries.length} 张贴图（${persistedTextures.skippedCount} 张因达场景上限跳过）`
            : `，保留 ${persistedTextures.entries.length} 张贴图`
          : ''
      notify(
        warnCount > 0
          ? `已导入模型「${displayName}」（${parsed.slots.length} 个材质槽${texPart}${animPart}，${warnCount} 条诊断提示）`
          : `已导入模型「${displayName}」（${parsed.slots.length} 个材质槽，${parsed.meshes.length} 个网格${texPart}${animPart}）`,
      )
      return entry
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入模型失败，请检查文件格式')
      return null
    } finally {
      importingModel.value = false
      importingStatusText.value = ''
    }
  }

  function collectSceneReferencedAssetIds(doc: SceneDocument): Set<string> {
    const used = new Set<string>()
    for (const model of doc.models) {
      for (const tex of model.textures ?? []) {
        if (tex.assetId.startsWith('asset:')) used.add(tex.assetId)
      }
    }
    for (const refEntry of doc.shaderRefs) {
      for (const ov of Object.values(refEntry.uniformOverrides ?? {})) {
        if (typeof ov.value === 'string' && ov.value.startsWith('asset:')) used.add(ov.value)
      }
    }
    for (const slotMap of Object.values(doc.slotUniformOverrides ?? {})) {
      for (const ov of Object.values(slotMap ?? {})) {
        if (typeof ov.value === 'string' && ov.value.startsWith('asset:')) used.add(ov.value)
      }
    }
    return used
  }

  function pruneUnusedSceneAssets(): void {
    const assets = sceneDoc.value.assets
    if (!assets) return
    const used = collectSceneReferencedAssetIds(sceneDoc.value)
    for (const id of Object.keys(assets)) {
      if (!used.has(id)) delete assets[id]
    }
    if (Object.keys(assets).length === 0) delete sceneDoc.value.assets
  }

  function removeModel(modelId: string): void {
    const idx = sceneDoc.value.models.findIndex(m => m.id === modelId)
    if (idx < 0) return
    remember()
    sceneDoc.value.models.splice(idx, 1)
    const prefix = `${modelId}::`
    for (const key of Object.keys(sceneDoc.value.slotAssignments)) {
      if (key.startsWith(prefix)) delete sceneDoc.value.slotAssignments[key]
    }
    for (const key of Object.keys(sceneDoc.value.meshOverrides)) {
      if (key.startsWith(prefix)) delete sceneDoc.value.meshOverrides[key]
    }
    if (sceneDoc.value.slotUniformOverrides) {
      for (const key of Object.keys(sceneDoc.value.slotUniformOverrides)) {
        if (key.startsWith(prefix)) delete sceneDoc.value.slotUniformOverrides[key]
      }
      if (Object.keys(sceneDoc.value.slotUniformOverrides).length === 0) {
        delete sceneDoc.value.slotUniformOverrides
      }
    }
    pruneUnusedSceneAssets()
    if (selection.value?.modelId === modelId) selection.value = null
  }

  function toggleModelVisible(modelId: string): void {
    const model = sceneDoc.value.models.find(m => m.id === modelId)
    if (!model) return
    remember()
    model.visible = !model.visible
  }

  function updateModelTransform(
    modelId: string,
    patch: Partial<SceneTransform>,
    txKey?: string,
  ): void {
    const model = sceneDoc.value.models.find(m => m.id === modelId)
    if (!model) return
    remember(txKey)
    if (patch.position) model.transform.position = [...patch.position] as [number, number, number]
    if (patch.rotation) model.transform.rotation = [...patch.rotation] as [number, number, number]
    if (patch.scale !== undefined && Number.isFinite(patch.scale) && patch.scale > 0.001) {
      model.transform.scale = patch.scale
    }
  }

  function setModelNormalize(modelId: string, normalize: boolean): void {
    const model = sceneDoc.value.models.find(m => m.id === modelId)
    if (!model || model.normalize === normalize) return
    remember()
    model.normalize = normalize
  }

  function updateModelAnimation(
    modelId: string,
    patch: Partial<SceneModelAnimationState>,
    txKey?: string,
  ): void {
    const model = sceneDoc.value.models.find(m => m.id === modelId)
    if (!model) return
    const current = resolveModelAnimationState(model.animation)
    const next = resolveModelAnimationState({ ...current, ...patch })
    if (
      model.animation &&
      current.clipIndex === next.clipIndex &&
      current.playing === next.playing &&
      current.loop === next.loop &&
      current.speed === next.speed
    ) {
      return
    }
    remember(txKey)
    model.animation = next
  }

  /** 添加已有着色器项目到场景引用列表（自动过滤非着色器项目并避免重复引用）。 */
  async function addShaderRef(projectId: string): Promise<SceneShaderRef | null> {
    const rec = await getProjectRecord(projectId)
    if (!rec || rec.kind !== 'shader') {
      notify('仅支持在场景中引用着色器项目（不支持自定义节点项目）')
      return null
    }
    const existing = sceneDoc.value.shaderRefs.find(r => r.projectId === projectId)
    if (existing) {
      notify(`着色器「${rec.name}」已在当前场景引用列表中`)
      return existing
    }
    remember()
    const color =
      SCENE_REF_COLOR_PRESETS[sceneDoc.value.shaderRefs.length % SCENE_REF_COLOR_PRESETS.length]!
    const refEntry: SceneShaderRef = {
      refId: makeShortUid('sref'),
      projectId,
      output: 'auto',
      labelColor: color,
    }
    sceneDoc.value.shaderRefs.push(refEntry)
    await refreshProjectLists()
    notify(`已引用着色器「${rec.name}」`)
    return refEntry
  }

  /** 从 `.starry.json` 导入着色器（先创建为独立着色器项目，再自动加入当前场景引用列表）。 */
  async function importShaderFileIntoScene(file: File): Promise<SceneShaderRef | null> {
    try {
      const res = parseDocumentDetailed(await file.text())
      if (!res.ok) {
        notify(res.error)
        return null
      }
      if (res.document.mode === 'aggregate') {
        notify('自定义节点文件不能直接作为场景材质引用，请导入着色器项目')
        return null
      }
      const now = Date.now()
      const projectId = generateProjectId('shader')
      const doc: DocumentState = { ...res.document, name: res.document.name.slice(0, 60) }
      await putProjectRecord({
        id: projectId,
        kind: 'shader',
        name: doc.name,
        createdAt: now,
        updatedAt: now,
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
        payload: serializeDocumentCompact(doc),
      })
      return await addShaderRef(projectId)
    } catch {
      notify('读取着色器文件失败，请选择有效的 .starry.json')
      return null
    }
  }

  function removeShaderRef(refId: string): void {
    const idx = sceneDoc.value.shaderRefs.findIndex(r => r.refId === refId)
    if (idx < 0) return
    remember()
    sceneDoc.value.shaderRefs.splice(idx, 1)
    for (const [k, v] of Object.entries(sceneDoc.value.slotAssignments)) {
      if (v === refId) {
        delete sceneDoc.value.slotAssignments[k]
        if (sceneDoc.value.slotUniformOverrides?.[k]) {
          delete sceneDoc.value.slotUniformOverrides[k]
        }
      }
    }
    if (sceneDoc.value.slotUniformOverrides && Object.keys(sceneDoc.value.slotUniformOverrides).length === 0) {
      delete sceneDoc.value.slotUniformOverrides
    }
    for (const [k, v] of Object.entries(sceneDoc.value.meshOverrides)) {
      if (v === refId) delete sceneDoc.value.meshOverrides[k]
    }
    pruneUnusedSceneAssets()
  }

  function relinkShaderRef(refId: string, nextProjectId: string): void {
    const target = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!target || target.projectId === nextProjectId) return
    remember()
    target.projectId = nextProjectId
    delete target.uniformOverrides
    if (sceneDoc.value.slotUniformOverrides) {
      for (const [k, v] of Object.entries(sceneDoc.value.slotAssignments)) {
        if (v === refId) delete sceneDoc.value.slotUniformOverrides[k]
      }
      if (Object.keys(sceneDoc.value.slotUniformOverrides).length === 0) {
        delete sceneDoc.value.slotUniformOverrides
      }
    }
    pruneUnusedSceneAssets()
  }

  function setShaderRefOutput(refId: string, output: SceneShaderOutputTarget): void {
    const target = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!target || target.output === output) return
    remember()
    target.output = output
  }

  /** 为指定模型的某个材质槽分配着色器（传 `''` 或 `'clay'` 清除分配回退灰模，同时清理旧着色器的槽位 Uniform 覆盖）。 */
  function assignSlotShader(modelId: string, slotKey: string, refId: string): void {
    const key = slotAssignmentKey(modelId, slotKey)
    const clean = !refId || refId === 'clay' ? '' : refId
    if ((sceneDoc.value.slotAssignments[key] ?? '') === clean) return
    remember()
    if (clean) sceneDoc.value.slotAssignments[key] = clean
    else delete sceneDoc.value.slotAssignments[key]
    if (sceneDoc.value.slotUniformOverrides?.[key]) {
      delete sceneDoc.value.slotUniformOverrides[key]
      if (Object.keys(sceneDoc.value.slotUniformOverrides).length === 0) {
        delete sceneDoc.value.slotUniformOverrides
      }
      pruneUnusedSceneAssets()
    }
  }

  /** 在场景中为某个引用着色器设置或更新一条 Uniform 覆盖。 */
  function setShaderRefUniformOverride(
    refId: string,
    uniformId: string,
    patch: {
      value?: MaterialUniformValue | undefined
      colorSpace?: TextureColorSpace | undefined
      wrap?: TextureWrapMode | undefined
      filter?: TextureFilterMode | undefined
    },
    txKey?: string,
  ): void {
    const refEntry = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!refEntry) return
    const baseDef: MaterialUniformDef | undefined = renderer.shaderUniformDefs.value[refId]?.find(
      u => u.id === uniformId,
    )
    const prev = refEntry.uniformOverrides?.[uniformId]
    const baseTexType = baseDef && isTextureUniformType(baseDef.type) ? baseDef.type : null
    const nextValue =
      patch.value !== undefined
        ? Array.isArray(patch.value)
          ? [...patch.value]
          : patch.value
        : prev
          ? Array.isArray(prev.value)
            ? [...prev.value]
            : prev.value
          : baseDef
            ? Array.isArray(baseDef.value)
              ? [...baseDef.value]
              : baseDef.value
            : baseTexType
              ? defaultTextureAssetFor(baseTexType)
              : DEFAULT_TEXTURE_UNIFORM_ASSET
    const isTex =
      baseTexType !== null ||
      patch.colorSpace !== undefined ||
      prev?.colorSpace !== undefined ||
      patch.wrap !== undefined ||
      prev?.wrap !== undefined ||
      patch.filter !== undefined ||
      prev?.filter !== undefined
    const nextEntry: SceneUniformOverride = {
      value: nextValue,
      ...(isTex
        ? {
            colorSpace:
              patch.colorSpace ??
              prev?.colorSpace ??
              baseDef?.colorSpace ??
              (baseTexType ? defaultTextureColorSpaceFor(baseTexType) : DEFAULT_TEXTURE_COLOR_SPACE),
            wrap: patch.wrap ?? prev?.wrap ?? baseDef?.wrap ?? DEFAULT_TEXTURE_WRAP,
            filter: patch.filter ?? prev?.filter ?? baseDef?.filter ?? DEFAULT_TEXTURE_FILTER,
          }
        : {}),
    }
    remember(txKey)
    refEntry.uniformOverrides ??= {}
    refEntry.uniformOverrides[uniformId] = nextEntry
    pruneUnusedSceneAssets()
  }

  function resetShaderRefUniformOverride(refId: string, uniformId: string): void {
    const refEntry = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!refEntry?.uniformOverrides || !Object.hasOwn(refEntry.uniformOverrides, uniformId)) return
    remember()
    delete refEntry.uniformOverrides[uniformId]
    if (Object.keys(refEntry.uniformOverrides).length === 0) delete refEntry.uniformOverrides
    pruneUnusedSceneAssets()
  }

  function resetAllShaderRefUniformOverrides(refId: string): void {
    const refEntry = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!refEntry?.uniformOverrides || Object.keys(refEntry.uniformOverrides).length === 0) return
    remember()
    delete refEntry.uniformOverrides
    pruneUnusedSceneAssets()
  }

  /** 在场景中为指定材质槽设置或更新一条 Uniform 覆盖（覆盖该槽所分配着色器的默认与引用级值）。 */
  function setSlotUniformOverride(
    modelId: string,
    slotKey: string,
    uniformId: string,
    patch: {
      value?: MaterialUniformValue | undefined
      colorSpace?: TextureColorSpace | undefined
      wrap?: TextureWrapMode | undefined
      filter?: TextureFilterMode | undefined
    },
    txKey?: string,
  ): void {
    const sKey = slotAssignmentKey(modelId, slotKey)
    const refId = sceneDoc.value.slotAssignments[sKey]
    if (!refId) return
    const refEntry = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    const baseDef = renderer.shaderUniformDefs.value[refId]?.find(u => u.id === uniformId)
    const baseTexType = baseDef && isTextureUniformType(baseDef.type) ? baseDef.type : null
    const inherited = refEntry?.uniformOverrides?.[uniformId]
    const prev = sceneDoc.value.slotUniformOverrides?.[sKey]?.[uniformId]
    const fallbackVal =
      inherited !== undefined
        ? inherited.value
        : baseDef !== undefined
          ? baseDef.value
          : baseTexType
            ? defaultTextureAssetFor(baseTexType)
            : DEFAULT_TEXTURE_UNIFORM_ASSET
    const rawVal = patch.value !== undefined ? patch.value : prev !== undefined ? prev.value : fallbackVal
    const nextValue = Array.isArray(rawVal) ? [...rawVal] : rawVal

    const isTex =
      baseTexType !== null ||
      patch.colorSpace !== undefined ||
      patch.wrap !== undefined ||
      patch.filter !== undefined ||
      prev?.colorSpace !== undefined ||
      prev?.wrap !== undefined ||
      prev?.filter !== undefined
    const nextEntry: SceneUniformOverride = {
      value: nextValue,
      ...(isTex
        ? {
            colorSpace:
              patch.colorSpace ??
              prev?.colorSpace ??
              inherited?.colorSpace ??
              baseDef?.colorSpace ??
              (baseTexType ? defaultTextureColorSpaceFor(baseTexType) : DEFAULT_TEXTURE_COLOR_SPACE),
            wrap: patch.wrap ?? prev?.wrap ?? inherited?.wrap ?? baseDef?.wrap ?? DEFAULT_TEXTURE_WRAP,
            filter: patch.filter ?? prev?.filter ?? inherited?.filter ?? baseDef?.filter ?? DEFAULT_TEXTURE_FILTER,
          }
        : {}),
    }

    remember(txKey)
    sceneDoc.value.slotUniformOverrides ??= {}
    sceneDoc.value.slotUniformOverrides[sKey] ??= {}
    sceneDoc.value.slotUniformOverrides[sKey][uniformId] = nextEntry
    pruneUnusedSceneAssets()
  }

  function resetSlotUniformOverride(modelId: string, slotKey: string, uniformId: string): void {
    const sKey = slotAssignmentKey(modelId, slotKey)
    const map = sceneDoc.value.slotUniformOverrides?.[sKey]
    if (!map || !Object.hasOwn(map, uniformId)) return
    remember()
    delete map[uniformId]
    if (Object.keys(map).length === 0) delete sceneDoc.value.slotUniformOverrides![sKey]
    if (Object.keys(sceneDoc.value.slotUniformOverrides!).length === 0) {
      delete sceneDoc.value.slotUniformOverrides
    }
    pruneUnusedSceneAssets()
  }

  function resetAllSlotUniformOverrides(modelId: string, slotKey: string): void {
    const sKey = slotAssignmentKey(modelId, slotKey)
    if (!sceneDoc.value.slotUniformOverrides?.[sKey]) return
    remember()
    delete sceneDoc.value.slotUniformOverrides[sKey]
    if (Object.keys(sceneDoc.value.slotUniformOverrides).length === 0) {
      delete sceneDoc.value.slotUniformOverrides
    }
    pruneUnusedSceneAssets()
  }

  /** 按材质槽内置贴图通道语义一键匹配该槽已分配着色器的 `texture2d` 自定义输入（单步可撤销）。 */
  function autoMatchSlotTextures(modelId: string, slotKey: string): number {
    const model = sceneDoc.value.models.find(m => m.id === modelId)
    if (!model) return 0
    const sKey = slotAssignmentKey(modelId, slotKey)
    const refId = sceneDoc.value.slotAssignments[sKey]
    if (!refId) return 0
    const uniforms = renderer.shaderUniformDefs.value[refId] ?? []
    const bindings = matchSlotTexturesToUniforms(model, slotKey, uniforms)
    if (bindings.length === 0) {
      notify('未找到与材质槽内置贴图通道相匹配的二维贴图自定义输入，可在下方下拉框手动选择')
      return 0
    }
    remember()
    sceneDoc.value.slotUniformOverrides ??= {}
    sceneDoc.value.slotUniformOverrides[sKey] ??= {}
    for (const b of bindings) {
      sceneDoc.value.slotUniformOverrides[sKey][b.uniformId] = {
        value: b.assetId,
        colorSpace: b.colorSpace,
        wrap: b.wrap,
        filter: b.filter,
      }
    }
    pruneUnusedSceneAssets()
    notify(`已自动匹配 ${bindings.length} 项材质槽贴图（${bindings.map(b => b.uniformName).join('、')}）`)
    return bindings.length
  }

  /** 在场景检查器中为着色器引用或材质槽的二维贴图 Uniform 覆盖上传本地图片资产。 */
  function uploadSceneUniformAsset(
    target:
      | { readonly scope: 'ref'; readonly refId: string; readonly uniformId: string }
      | { readonly scope: 'slot'; readonly modelId: string; readonly slotKey: string; readonly uniformId: string },
    record: TextureAssetRecord,
  ): void {
    const existingCount = Object.keys(sceneDoc.value.assets ?? {}).length
    if (existingCount >= MAX_SCENE_ASSETS) {
      notify(`无法导入贴图：当前场景贴图资产已达上限（${MAX_SCENE_ASSETS} 张）`)
      return
    }
    const suffix = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    const assetId = `asset:${suffix}`
    if (record.blob) {
      void putAssetBlob(assetId, record.blob)
    } else if (record.dataUrl) {
      void putAssetDataUrl(assetId, record.dataUrl)
    }
    const tx = `upload:${assetId}`
    remember(tx)
    sceneDoc.value.assets ??= {}
    sceneDoc.value.assets[assetId] = {
      name: record.name,
      ...(record.width !== undefined ? { width: record.width } : {}),
      ...(record.height !== undefined ? { height: record.height } : {}),
      ...(record.layers !== undefined ? { layers: record.layers } : {}),
    }
    if (target.scope === 'ref') {
      setShaderRefUniformOverride(target.refId, target.uniformId, { value: assetId }, tx)
    } else {
      setSlotUniformOverride(target.modelId, target.slotKey, target.uniformId, { value: assetId }, tx)
    }
    endTransaction()
    notify(`已导入场景覆盖贴图「${record.name}」`)
  }

  /** 为单个网格设置覆盖策略：`''`（跟随材质槽）、`'clay'`（强制灰模）或某个 `refId`。 */
  function setMeshOverride(modelId: string, meshPath: string, value: string): void {
    const key = meshOverrideKey(modelId, meshPath)
    if ((sceneDoc.value.meshOverrides[key] ?? '') === value) return
    remember()
    if (value) sceneDoc.value.meshOverrides[key] = value
    else delete sceneDoc.value.meshOverrides[key]
  }

  function updateCameraState(next: SceneCameraState): void {
    sceneDoc.value.camera = {
      target: [...next.target] as [number, number, number],
      yaw: next.yaw,
      pitch: next.pitch,
      distance: next.distance,
    }
  }

  function resetCamera(slot: 'viewport' | 'preview' = 'viewport'): void {
    const def = createDefaultSceneCamera()
    renderer.setCamera(slot, def)
    if (slot === 'viewport') updateCameraState(def)
  }

  function frameSelection(slot: 'viewport' | 'preview' = 'viewport'): void {
    const focus = renderer.computeFocusTarget(selection.value)
    renderer.setCamera(slot, focus)
    if (slot === 'viewport') updateCameraState(renderer.getCamera('viewport'))
  }

  /** 记录进入工作台编辑某个着色器项目的场景上下文（`sceneContext`）。 */
  async function enterEditShaderContext(refId: string): Promise<string | null> {
    const sceneId = currentSceneId.value
    if (!sceneId) return null
    const refEntry = sceneDoc.value.shaderRefs.find(r => r.refId === refId)
    if (!refEntry) return null
    await persistSceneNow()
    sceneContext.value = {
      sceneId,
      sceneName: sceneDoc.value.name,
      refId,
      projectId: refEntry.projectId,
    }
    return refEntry.projectId
  }

  function clearSceneContext(): void {
    sceneContext.value = null
  }

  /** 打包导出当前场景为 `.starry-scene.zip`。 */
  async function exportSceneZip(): Promise<void> {
    await persistSceneNow()
    const stats = await exportSceneArchiveZip(sceneDoc.value)
    const missingNote =
      stats.missingModels > 0 || stats.missingShaders > 0
        ? `（跳过 ${stats.missingModels} 个缺失模型、${stats.missingShaders} 个缺失着色器）`
        : ''
    notify(
      `已打包导出「${sceneDoc.value.name}.starry-scene.zip」（${stats.exportedModels} 模型 · ${stats.exportedShaders} 着色器）${missingNote}`,
    )
  }

  /** 导入 `.starry-scene.zip` 并在场景视图中直接打开。 */
  async function importSceneZip(file: File): Promise<boolean> {
    importingModel.value = true
    importingStatusText.value = `正在解压并导入场景归档「${file.name}」…`
    try {
      const res = await importSceneArchiveZip(file)
      await refreshProjectLists()
      await openSceneById(res.sceneProjectId)
      notify(
        `已导入场景「${res.sceneName}」（${res.importedModels} 模型 · ${res.importedShaders} 个独立着色器项目）`,
      )
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入场景归档失败')
      return false
    } finally {
      importingModel.value = false
      importingStatusText.value = ''
    }
  }

  /** 导出当前场景视窗的高清 PNG 截图。 */
  async function exportScreenshot(width = 1600, height = 1000): Promise<void> {
    await renderer.exportScreenshotPng(width, height, sceneDoc.value.name, 'viewport')
    notify(`场景截图（${width}×${height}）已导出`)
  }

  onMounted(() => {
    void refreshProjectLists()
    void loadAvailableSceneTexturesMeta()
    unsubProjects = subscribeProjectChanges(evt => {
      void refreshProjectLists()
      if (!currentSceneId.value && evt.kind === 'scene') {
        void loadAvailableSceneTexturesMeta()
      }
      if (evt.projectId === currentSceneId.value) {
        if (evt.type === 'delete') {
          currentSceneId.value = null
          if (sceneContext.value?.sceneId === evt.projectId) {
            sceneContext.value = null
          }
        } else if (evt.type === 'put') {
          void getProjectRecord(evt.projectId).then(rec => {
            if (rec && rec.id === currentSceneId.value && rec.name !== sceneDoc.value.name) {
              suppressAutoSave = true
              sceneDoc.value.name = rec.name
            }
          })
        }
        return
      }
      // 任何被场景引用的着色器项目发生变化时自动刷新对应 ShaderRuntime
      if (sceneDoc.value.shaderRefs.some(r => r.projectId === evt.projectId)) {
        void renderer.refreshReferencedProject(evt.projectId)
      }
    })
  })

  onBeforeUnmount(() => {
    clearTimeout(saveTimer)
    unsubProjects?.()
    unsubProjects = null
    renderer.dispose()
  })

  return {
    renderer,
    currentSceneId,
    sceneDoc,
    availableSceneDoc,
    selection,
    sceneContext,
    saveStatus,
    importingModel,
    importingStatusText,
    shaderProjects,
    shaderProjectById,
    sceneProjects,
    canUndo,
    canRedo,
    undo,
    redo,
    endTransaction,
    persistSceneNow,
    openSceneById,
    createNewScene,
    ensureActiveScene,
    renameScene,
    importModelFile,
    removeModel,
    toggleModelVisible,
    updateModelTransform,
    setModelNormalize,
    updateModelAnimation,
    addShaderRef,
    importShaderFileIntoScene,
    removeShaderRef,
    relinkShaderRef,
    setShaderRefOutput,
    assignSlotShader,
    setMeshOverride,
    setShaderRefUniformOverride,
    resetShaderRefUniformOverride,
    resetAllShaderRefUniformOverrides,
    setSlotUniformOverride,
    resetSlotUniformOverride,
    resetAllSlotUniformOverrides,
    autoMatchSlotTextures,
    uploadSceneUniformAsset,
    loadAvailableSceneTexturesMeta,
    updateCameraState,
    resetCamera,
    frameSelection,
    enterEditShaderContext,
    clearSceneContext,
    exportSceneZip,
    importSceneZip,
    exportScreenshot,
  }
}

export type SceneEditorState = ReturnType<typeof useSceneEditor>
