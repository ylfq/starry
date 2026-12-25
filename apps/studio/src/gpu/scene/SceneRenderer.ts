/**
 * 3D 预览场景实时 WebGPU 渲染器。
 *
 * 核心职责：
 * - 托管单一共享 `THREE.Scene`（沿用工作室 HDR PMREM 背景与 TSL 棚拍光照，与单着色器预览观感完全一致）；
 * - 维护 N 个相互隔离的 `ShaderRuntime`（每个引用项目独立 `UniformStore` 与代理网格无闪烁编译）；
 * - 负责模型几何挂载、尺寸归一化即时切换、按「网格覆盖 > 材质槽分配 > 灰模兜底」解析材质与缺失属性补全；
 * - 仅在有脏标记或已分配着色器含时间动画时挂载 `requestAnimationFrame`，空闲与休眠态零开销；
 * - 支持全屏场景视窗与工作台右侧「场景」预览模式共享同一渲染器但各自保留独立相机姿态；
 * - 提供 CPU Raycaster 网格拾取、叠加线框描边高亮（零侵入用户着色器）、设备丢失恢复与离屏 PNG 截图导出。
 */

import { ref, shallowRef, watch, type Ref, type WatchStopHandle } from 'vue'
import { screenUV, sRGBTransferOETF, texture } from 'three/tsl'
import {
  Box3,
  Color,
  Group,
  HalfFloatType,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Raycaster,
  RenderTarget,
  RGBAFormat,
  Scene,
  Sphere,
  UnsignedByteType,
  Vector2,
  type BufferGeometry,
  type CanvasTarget,
  type Node,
  type NodeMaterial,
} from 'three/webgpu'
import { downloadBlob, sanitizeFileStem } from '../../utils/download'
import { getModelBlob } from '../assets/ModelBlobStore'
import { TextureAssetStore } from '../assets/TextureAssetStore'
import type { GPUContext } from '../core/GPUContext'
import { BASE_ENV_BACKGROUND_INTENSITY } from '../core/StudioEnvironment'
import { applyToneMappingTsl } from '../core/ToneMapping'
import type { UniformStore } from '../core/UniformStore'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  type TextureAssetRecord,
  type ToneMappingMode,
} from '../types'
import { ensureGeometryCustomAttributes, parseModelBlob, type ParsedModelAsset } from './ModelImporter'
import {
  createDefaultSceneCamera,
  resolveMeshAssignment,
  type SceneCameraState,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneModelEntry,
  type SceneSelection,
  type ShaderRuntimeStatus,
} from './SceneTypes'
import {
  buildClayMaterial,
  buildMissingMaterial,
  ShaderRuntime,
  type ShaderProjectPayload,
} from './ShaderRuntime'

interface LoadedModelMesh {
  readonly path: string
  readonly name: string
  readonly slotKey: string
  readonly mesh: Mesh
  readonly geometry: BufferGeometry
}

interface LoadedModelInstance {
  readonly modelId: string
  readonly modelBlobId: string
  readonly rootGroup: Group
  readonly normGroup: Group
  readonly center: [number, number, number]
  readonly radius: number
  readonly meshes: Map<string, LoadedModelMesh>
  readonly importDiagnostics: Omit<SceneDiagnostic, 'modelId'>[]
}

interface AttachedSceneSurface {
  readonly slot: 'viewport' | 'preview'
  readonly canvas: HTMLCanvasElement
  target: CanvasTarget
  width: number
  height: number
}

/** 拾取结果：命中网格所属模型、网格路径与材质槽键。 */
export interface ScenePickResult {
  readonly modelId: string
  readonly meshPath: string
  readonly slotKey: string
}

export type SceneShaderLoader = (projectId: string) => Promise<{
  readonly ok: true
  readonly payload: ShaderProjectPayload
  readonly assets?: Readonly<Record<string, TextureAssetRecord>> | undefined
} | {
  readonly ok: false
  readonly reason: string
}>

/** 3D 预览场景实时渲染调度器。 */
export class SceneRenderer {
  readonly compilingTotal: Ref<number> = ref(0)
  readonly compilingDone: Ref<number> = ref(0)
  readonly isCompiling: Ref<boolean> = ref(false)
  readonly hasAnimatedShader: Ref<boolean> = ref(false)
  readonly runtimeStatuses: Ref<Readonly<Record<string, { status: ShaderRuntimeStatus; error: string }>>> =
    shallowRef({})
  readonly diagnostics: Ref<readonly SceneDiagnostic[]> = shallowRef([])

  private readonly ctx: GPUContext
  private readonly sharedAssets: TextureAssetStore
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(38, 1, 0.05, 160)
  private readonly raycaster = new Raycaster()

  private readonly modelsRoot = new Group()
  private readonly highlightGroup = new Group()
  private readonly highlightMaterial: MeshBasicNodeMaterial
  private readonly placeholderMaterial: MeshBasicNodeMaterial

  private clayMat: { material: NodeMaterial; store: UniformStore } | null = null
  private missingMat: { material: NodeMaterial; store: UniformStore } | null = null
  private clayCompiledToneMapping: ToneMappingMode | null = null

  private readonly loadedModels = new Map<string, LoadedModelInstance>()
  private readonly loadingModelBlobs = new Map<string, Promise<void>>()
  private readonly missingBlobModels = new Set<string>()
  private readonly runtimes = new Map<string, ShaderRuntime>()
  private readonly combinedAssets: Record<string, TextureAssetRecord> = {}
  private readonly missingAttrDiagnostics = new Map<string, SceneDiagnostic[]>()

  private activeDoc: SceneDocument | null = null
  private activeSelection: SceneSelection = null
  private activeSurface: AttachedSceneSurface | null = null
  private shaderLoader: SceneShaderLoader | null = null

  /** 独立维护场景主视窗与工作台「场景」预览面板的两套相机状态。 */
  private readonly cameras: Record<'viewport' | 'preview', SceneCameraState> = {
    viewport: createDefaultSceneCamera(),
    preview: createDefaultSceneCamera(),
  }

  private envIntensity = 1
  private toneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING
  private exposure = DEFAULT_EXPOSURE
  private seconds = 0
  private playing = true

  private dirty = true
  private rafId = 0
  private lastAnimTime = 0
  private disposed = false

  private unsubRecovered: (() => void) | null = null
  private stopStatusWatch: WatchStopHandle | null = null

  constructor(ctx: GPUContext, sharedAssets?: TextureAssetStore) {
    this.ctx = ctx
    this.sharedAssets =
      sharedAssets ??
      new TextureAssetStore(() => {
        this.markDirty()
      })

    this.scene.backgroundBlurriness = 0.46
    this.scene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY
    this.scene.add(this.modelsRoot)
    this.scene.add(this.highlightGroup)

    this.highlightMaterial = new MeshBasicNodeMaterial()
    this.highlightMaterial.color = new Color('#38e8ff')
    this.highlightMaterial.wireframe = true
    this.highlightMaterial.transparent = true
    this.highlightMaterial.opacity = 0.65
    this.highlightMaterial.depthTest = true
    this.highlightMaterial.depthWrite = false
    this.highlightMaterial.toneMapped = false

    this.placeholderMaterial = new MeshBasicNodeMaterial()
    this.placeholderMaterial.color = new Color('#8c949e')
    this.placeholderMaterial.toneMapped = false

    this.unsubRecovered = this.ctx.onRecovered(() => {
      this.scene.background = this.ctx.envBackgroundTexture
      this.disposeBuiltinMaterials()
      this.clayCompiledToneMapping = null
      if (this.activeSurface) {
        try {
          this.ctx.detach(this.activeSurface.target)
        } catch {
          /* 忽略旧设备卸载异常 */
        }
        this.activeSurface.target = this.ctx.attach(this.activeSurface.canvas)
      }
      this.ensureBuiltinMaterials()
      for (const rt of this.runtimes.values()) {
        rt.handleDeviceRecovered(this.toneMapping)
      }
      this.reapplyAllMeshMaterials()
      this.markDirty()
    })

    this.stopStatusWatch = watch(this.ctx.status, status => {
      if (status === 'ready') {
        this.scene.background = this.ctx.envBackgroundTexture
        this.ensureBuiltinMaterials()
        for (const rt of this.runtimes.values()) {
          if (rt.status === 'idle' || (!rt.material && rt.status !== 'missing' && rt.status !== 'error')) {
            rt.recompile(this.toneMapping)
          }
        }
        this.reapplyAllMeshMaterials()
        this.syncCompileProgress()
        this.markDirty()
      }
    })
  }

  /** 注册按项目 ID 加载着色器数据的异步读取器（由 `editor/scene/` 注入）。 */
  setShaderLoader(loader: SceneShaderLoader): void {
    this.shaderLoader = loader
  }

  /** 挂接当前可见的场景渲染画布（同一时刻仅绘制可见的 `viewport` 或 `preview` 之一）。 */
  attachSurface(
    slot: 'viewport' | 'preview',
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
  ): void {
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    if (this.activeSurface && this.activeSurface.canvas === canvas && this.activeSurface.slot === slot) {
      if (this.activeSurface.width !== w || this.activeSurface.height !== h) {
        this.activeSurface.width = w
        this.activeSurface.height = h
        this.markDirty()
      }
      return
    }
    if (this.activeSurface) {
      this.ctx.detach(this.activeSurface.target)
    }
    this.activeSurface = {
      slot,
      canvas,
      target: this.ctx.attach(canvas),
      width: w,
      height: h,
    }
    this.scene.background = this.ctx.envBackgroundTexture
    this.ensureBuiltinMaterials()
    this.markDirty()
  }

  /** 卸载指定槽位的画布（切离场景视图且无 sceneContext 时自动休眠零开销）。 */
  detachSurface(slot: 'viewport' | 'preview', canvas?: HTMLCanvasElement): void {
    if (!this.activeSurface || this.activeSurface.slot !== slot) return
    if (canvas && this.activeSurface.canvas !== canvas) return
    this.ctx.detach(this.activeSurface.target)
    this.activeSurface = null
    this.stopRaf()
  }

  /** 主动休眠渲染器（停止帧循环，保留已加载模型与运行时直至关闭场景）。 */
  sleep(): void {
    if (this.activeSurface) {
      this.ctx.detach(this.activeSurface.target)
      this.activeSurface = null
    }
    this.stopRaf()
  }

  setEnvIntensity(intensity: number): void {
    const clamped = Number.isFinite(intensity) ? Math.max(0, intensity) : 1
    if (Object.is(this.envIntensity, clamped)) return
    this.envIntensity = clamped
    this.scene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * clamped
    this.markDirty()
  }

  setToneMapping(mode: ToneMappingMode): void {
    if (this.toneMapping === mode) return
    this.toneMapping = mode
    this.ensureBuiltinMaterials()
    for (const rt of this.runtimes.values()) {
      rt.recompile(mode)
    }
    this.syncCompileProgress()
    this.markDirty()
  }

  setExposure(exposure: number): void {
    const clamped = clampExposure(exposure)
    if (Object.is(this.exposure, clamped)) return
    this.exposure = clamped
    this.markDirty()
  }

  setPlayback(playing: boolean, seconds: number): void {
    this.playing = playing
    this.seconds = seconds
    for (const rt of this.runtimes.values()) {
      rt.setSeconds(seconds)
    }
    this.markDirty()
  }

  setSeconds(seconds: number): void {
    if (Object.is(this.seconds, seconds)) return
    this.seconds = seconds
    for (const rt of this.runtimes.values()) {
      rt.setSeconds(seconds)
    }
    if (this.hasAnimatedShader.value) {
      this.markDirty()
    }
  }

  getCamera(slot: 'viewport' | 'preview'): SceneCameraState {
    const c = this.cameras[slot]
    return {
      target: [c.target[0], c.target[1], c.target[2]],
      yaw: c.yaw,
      pitch: c.pitch,
      distance: c.distance,
    }
  }

  setCamera(slot: 'viewport' | 'preview', next: Partial<SceneCameraState>): void {
    const c = this.cameras[slot]
    if (next.target) c.target = [next.target[0], next.target[1], next.target[2]]
    if (next.yaw !== undefined && Number.isFinite(next.yaw)) c.yaw = next.yaw
    if (next.pitch !== undefined && Number.isFinite(next.pitch)) {
      c.pitch = Math.max(-1.48, Math.min(1.48, next.pitch))
    }
    if (next.distance !== undefined && Number.isFinite(next.distance)) {
      c.distance = Math.max(0.25, Math.min(40, next.distance))
    }
    if (this.activeSurface?.slot === slot) {
      this.markDirty()
    }
  }

  /** 将当前场景文档状态全量同步到渲染器（模型列表、Transform/归一化、着色器引用与分配关系）。 */
  syncSceneDocument(doc: SceneDocument, options?: { readonly syncCamera?: boolean }): void {
    this.activeDoc = doc
    if (options?.syncCamera) {
      this.cameras.viewport = {
        target: [...doc.camera.target],
        yaw: doc.camera.yaw,
        pitch: doc.camera.pitch,
        distance: doc.camera.distance,
      }
      this.cameras.preview = {
        target: [...doc.camera.target],
        yaw: doc.camera.yaw,
        pitch: doc.camera.pitch,
        distance: doc.camera.distance,
      }
    }

    this.ensureBuiltinMaterials()
    this.reconcileModels(doc.models)
    this.reconcileShaderRefs(doc)
    this.reapplyAllMeshMaterials()
    this.rebuildHighlightOverlay()
    this.rebuildDiagnostics()
    this.syncCompileProgress()
    this.markDirty()
  }

  /** 将刚导入解析好的模型资产直接注入缓存，避免重复从 IndexedDB 读取和解析。 */
  registerParsedModel(model: SceneModelEntry, parsed: ParsedModelAsset): void {
    if (this.loadedModels.has(model.id)) {
      this.disposeModelInstance(this.loadedModels.get(model.id)!)
      this.loadedModels.delete(model.id)
    }
    this.missingBlobModels.delete(model.id)
    const inst = this.createModelInstance(model, parsed)
    this.loadedModels.set(model.id, inst)
    this.modelsRoot.add(inst.rootGroup)
    this.applyModelTransform(inst, model)
    this.reapplyAllMeshMaterials()
    this.rebuildHighlightOverlay()
    this.rebuildDiagnostics()
    this.markDirty()
  }

  /**
   * 实时编辑被场景引用的着色器项目 P 时，直接将工作台已求解图推送给对应运行时：
   * 改数值参数仅同步 Uniform 零重编译；改结构时后台代理预编译无缝替换。
   */
  pushLiveShaderUpdate(
    projectId: string,
    payload: ShaderProjectPayload,
    assets?: Readonly<Record<string, TextureAssetRecord>>,
  ): void {
    if (assets) {
      this.mergeTextureAssets(assets)
    }
    let matched = false
    for (const rt of this.runtimes.values()) {
      if (rt.projectId !== projectId) continue
      matched = true
      rt.syncPayload(payload, this.toneMapping, { alreadyResolved: true })
    }
    if (matched) {
      this.syncCompileProgress()
      this.markDirty()
    }
  }

  /** 当某个被引用项目在 `ProjectStore` 中发生保存或删除时刷新对应运行时。 */
  async refreshReferencedProject(projectId: string): Promise<void> {
    if (!this.shaderLoader) return
    const matching = [...this.runtimes.values()].filter(rt => rt.projectId === projectId)
    if (matching.length === 0) return

    const loaded = await this.shaderLoader(projectId)
    if (this.disposed) return
    for (const rt of matching) {
      if (this.runtimes.get(rt.refId) !== rt) continue
      if (!loaded.ok) {
        rt.markMissing(loaded.reason)
      } else {
        if (loaded.assets) this.mergeTextureAssets(loaded.assets)
        rt.syncPayload(loaded.payload, this.toneMapping)
      }
    }
    this.syncCompileProgress()
    this.markDirty()
  }

  /** 设置当前选中项并刷新叠加线框描边高亮。 */
  setSelection(selection: SceneSelection): void {
    this.activeSelection = selection
    this.rebuildHighlightOverlay()
    this.markDirty()
  }

  /** 计算选中目标（或全场景）的包围球中心与推荐相机距离（供 `F` 键对准使用）。 */
  computeFocusTarget(selection: SceneSelection): { target: [number, number, number]; distance: number } {
    this.modelsRoot.updateMatrixWorld(true)
    const box = new Box3()

    if (selection) {
      const inst = this.loadedModels.get(selection.modelId)
      if (inst) {
        if (selection.kind === 'model') {
          box.setFromObject(inst.rootGroup)
        } else if (selection.kind === 'mesh') {
          const m = inst.meshes.get(selection.meshPath)
          if (m) box.setFromObject(m.mesh)
        } else if (selection.kind === 'slot') {
          for (const m of inst.meshes.values()) {
            if (m.slotKey === selection.slotKey) box.expandByObject(m.mesh)
          }
        }
      }
    }
    if (box.isEmpty()) {
      box.setFromObject(this.modelsRoot)
    }
    if (box.isEmpty()) {
      return { target: [0, 0, 0], distance: 3.4 }
    }
    const sphere = new Sphere()
    box.getBoundingSphere(sphere)
    const radius = Math.max(0.15, sphere.radius)
    const distance = Math.max(0.8, Math.min(28, radius * 2.85))
    return {
      target: [sphere.center.x, sphere.center.y, sphere.center.z],
      distance,
    }
  }

  /** 在未置换原始几何体上执行 CPU Raycaster 拾取（传入画布归一化 NDC 坐标 [-1, 1]）。 */
  pickAtNdc(ndcX: number, ndcY: number, slot: 'viewport' | 'preview' = 'viewport'): ScenePickResult | null {
    const surface = this.activeSurface
    const aspect = surface && surface.height > 0 ? surface.width / surface.height : 1
    this.applyCameraToThree(this.cameras[slot], aspect)
    this.modelsRoot.updateMatrixWorld(true)

    const pickables: Mesh[] = []
    for (const inst of this.loadedModels.values()) {
      if (!inst.rootGroup.visible) continue
      for (const m of inst.meshes.values()) {
        pickables.push(m.mesh)
      }
    }
    if (pickables.length === 0) return null

    this.raycaster.setFromCamera(new Vector2(ndcX, ndcY), this.camera)
    const hits = this.raycaster.intersectObjects(pickables, false)
    for (const hit of hits) {
      const data = hit.object.userData as { modelId?: string; meshPath?: string; slotKey?: string } | undefined
      if (data?.modelId && data.meshPath && data.slotKey) {
        return {
          modelId: data.modelId,
          meshPath: data.meshPath,
          slotKey: data.slotKey,
        }
      }
    }
    return null
  }

  /** 离屏渲染当前场景为高清 PNG 截图并触发下载（沿用全局色调映射、曝光与环境光偏好）。 */
  async exportScreenshotPng(
    width: number,
    height: number,
    sceneName: string,
    slot: 'viewport' | 'preview' = 'viewport',
  ): Promise<void> {
    const renderer = this.ctx.renderer
    if (!renderer || this.ctx.status.value !== 'ready') {
      throw new Error('WebGPU 渲染器尚未就绪')
    }
    const w = Math.max(256, Math.min(2048, Math.round(width)))
    const h = Math.max(256, Math.min(2048, Math.round(height)))

    const prevHighlightVis = this.highlightGroup.visible
    this.highlightGroup.visible = false
    this.scene.background = this.ctx.envBackgroundTexture
    this.scene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * this.envIntensity
    this.applyCameraToThree(this.cameras[slot], w / h)

    const rtHdr = new RenderTarget(w, h, {
      format: RGBAFormat,
      type: HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    })
    const rtOut = new RenderTarget(w, h, {
      format: RGBAFormat,
      type: UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    })
    const blitMat = new MeshBasicNodeMaterial()
    blitMat.toneMapped = false
    const sampledRgb = texture(rtHdr.texture, screenUV).rgb as Node<'vec3'>
    const mapped = applyToneMappingTsl(sampledRgb, this.toneMapping, this.exposure)
    blitMat.colorNode = (sRGBTransferOETF(mapped.max(0)) as Node<'vec3'>).clamp(0, 1)

    try {
      this.ctx.renderCustomSceneToTarget(rtHdr, this.scene, this.camera, {
        toneMapping: 'none',
        exposure: 1,
        envIntensity: this.envIntensity,
      })
      this.ctx.renderToTarget(blitMat, rtOut, 1)
      const raw = await renderer.readRenderTargetPixelsAsync(rtOut, 0, 0, w, h)
      const pixels = new Uint8ClampedArray(raw.buffer, raw.byteOffset, w * h * 4)

      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx2d = canvas.getContext('2d')
      if (!ctx2d) throw new Error('无法创建截图画布上下文')
      ctx2d.putImageData(new ImageData(new Uint8ClampedArray(pixels), w, h), 0, 0)
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('无法编码 PNG 截图'))), 'image/png')
      })
      downloadBlob(blob, `${sanitizeFileStem(sceneName)}_scene_${w}x${h}.png`)
    } finally {
      this.highlightGroup.visible = prevHighlightVis
      rtHdr.dispose()
      rtOut.dispose()
      blitMat.dispose()
    }
  }

  private mergeTextureAssets(records: Readonly<Record<string, TextureAssetRecord>>): void {
    let changed = false
    for (const [id, rec] of Object.entries(records)) {
      const cur = this.combinedAssets[id]
      if (!cur || cur.rev !== rec.rev || cur.name !== rec.name) {
        this.combinedAssets[id] = { ...rec }
        changed = true
      }
    }
    if (changed) {
      this.sharedAssets.syncAssets(this.combinedAssets)
    }
  }

  private ensureBuiltinMaterials(): void {
    if (this.ctx.status.value !== 'ready') return
    if (this.clayMat && this.missingMat && this.clayCompiledToneMapping === this.toneMapping) return

    const prevClay = this.clayMat
    const prevMissing = this.missingMat
    const nextClay = buildClayMaterial(this.ctx, this.sharedAssets, this.toneMapping)
    const nextMissing = buildMissingMaterial(this.ctx, this.sharedAssets, this.toneMapping)
    this.clayMat = nextClay
    this.missingMat = nextMissing
    this.clayCompiledToneMapping = this.toneMapping

    if (prevClay) {
      prevClay.material.dispose()
      prevClay.store.clear()
    }
    if (prevMissing) {
      prevMissing.material.dispose()
      prevMissing.store.clear()
    }
  }

  private disposeBuiltinMaterials(): void {
    if (this.clayMat) {
      this.clayMat.material.dispose()
      this.clayMat.store.clear()
      this.clayMat = null
    }
    if (this.missingMat) {
      this.missingMat.material.dispose()
      this.missingMat.store.clear()
      this.missingMat = null
    }
  }

  private reconcileModels(models: readonly SceneModelEntry[]): void {
    const keepIds = new Set(models.map(m => m.id))
    for (const [id, inst] of this.loadedModels) {
      if (!keepIds.has(id)) {
        this.disposeModelInstance(inst)
        this.loadedModels.delete(id)
      }
    }
    for (const id of [...this.missingBlobModels]) {
      if (!keepIds.has(id)) this.missingBlobModels.delete(id)
    }

    for (const model of models) {
      const existing = this.loadedModels.get(model.id)
      if (existing && existing.modelBlobId === model.modelBlobId) {
        this.applyModelTransform(existing, model)
        continue
      }
      if (existing) {
        this.disposeModelInstance(existing)
        this.loadedModels.delete(model.id)
      }
      void this.loadModelFromStore(model)
    }
  }

  private async loadModelFromStore(model: SceneModelEntry): Promise<void> {
    const loadKey = `${model.id}:${model.modelBlobId}`
    if (this.loadingModelBlobs.has(loadKey)) return
    const task = (async () => {
      try {
        const blob = await getModelBlob(model.modelBlobId)
        if (this.disposed) return
        if (!blob) {
          this.missingBlobModels.add(model.id)
          this.rebuildDiagnostics()
          return
        }
        const parsed = await parseModelBlob(blob, model.name)
        if (this.disposed) {
          for (const pm of parsed.parsedMeshes) pm.geometry.dispose()
          return
        }
        const latestModel = this.activeDoc?.models.find(m => m.id === model.id)
        if (!latestModel || latestModel.modelBlobId !== model.modelBlobId) {
          for (const pm of parsed.parsedMeshes) pm.geometry.dispose()
          return
        }
        this.registerParsedModel(latestModel, parsed)
      } catch {
        this.missingBlobModels.add(model.id)
        this.rebuildDiagnostics()
      } finally {
        this.loadingModelBlobs.delete(loadKey)
      }
    })()
    this.loadingModelBlobs.set(loadKey, task)
  }

  private createModelInstance(model: SceneModelEntry, parsed: ParsedModelAsset): LoadedModelInstance {
    const rootGroup = new Group()
    const normGroup = new Group()
    rootGroup.add(normGroup)

    const meshes = new Map<string, LoadedModelMesh>()
    const initialMat = this.clayMat?.material ?? this.placeholderMaterial

    for (const pm of parsed.parsedMeshes) {
      const mesh = new Mesh(pm.geometry, initialMat)
      mesh.name = pm.name
      mesh.userData = { modelId: model.id, meshPath: pm.path, slotKey: pm.slotKey }
      normGroup.add(mesh)
      meshes.set(pm.path, {
        path: pm.path,
        name: pm.name,
        slotKey: pm.slotKey,
        mesh,
        geometry: pm.geometry,
      })
    }

    return {
      modelId: model.id,
      modelBlobId: model.modelBlobId,
      rootGroup,
      normGroup,
      center: parsed.center,
      radius: parsed.radius,
      meshes,
      importDiagnostics: parsed.diagnostics,
    }
  }

  private applyModelTransform(inst: LoadedModelInstance, model: SceneModelEntry): void {
    inst.rootGroup.visible = model.visible
    inst.rootGroup.position.set(model.transform.position[0], model.transform.position[1], model.transform.position[2])
    inst.rootGroup.rotation.set(model.transform.rotation[0], model.transform.rotation[1], model.transform.rotation[2])
    const s = Number.isFinite(model.transform.scale) && model.transform.scale > 1e-4 ? model.transform.scale : 1
    inst.rootGroup.scale.setScalar(s)

    if (model.normalize) {
      const invR = 1 / Math.max(1e-5, inst.radius)
      inst.normGroup.scale.setScalar(invR)
      inst.normGroup.position.set(-inst.center[0] * invR, -inst.center[1] * invR, -inst.center[2] * invR)
    } else {
      inst.normGroup.scale.setScalar(1)
      inst.normGroup.position.set(0, 0, 0)
    }
  }

  private disposeModelInstance(inst: LoadedModelInstance): void {
    this.modelsRoot.remove(inst.rootGroup)
    for (const m of inst.meshes.values()) {
      m.geometry.dispose()
    }
    inst.meshes.clear()
  }

  private reconcileShaderRefs(doc: SceneDocument): void {
    const keepRefIds = new Set(doc.shaderRefs.map(r => r.refId))
    for (const [refId, rt] of this.runtimes) {
      if (!keepRefIds.has(refId)) {
        rt.dispose()
        this.runtimes.delete(refId)
      }
    }

    for (const refEntry of doc.shaderRefs) {
      const existing = this.runtimes.get(refEntry.refId)
      if (existing) {
        const projectChanged = existing.projectId !== refEntry.projectId
        const outputChanged = existing.output !== refEntry.output
        if (projectChanged || outputChanged) {
          existing.projectId = refEntry.projectId
          existing.output = refEntry.output
          void this.loadShaderIntoRuntime(existing)
        }
        continue
      }

      const rt = new ShaderRuntime(refEntry.refId, refEntry.projectId, refEntry.output, this.ctx, this.sharedAssets, {
        onMaterialSwapped: () => {
          this.reapplyAllMeshMaterials()
          this.rebuildDiagnostics()
          this.syncCompileProgress()
          this.markDirty()
        },
        onUniformUpdated: () => {
          this.syncCompileProgress()
          this.markDirty()
        },
      })
      rt.setSeconds(this.seconds)
      this.runtimes.set(refEntry.refId, rt)
      void this.loadShaderIntoRuntime(rt)
    }
  }

  private async loadShaderIntoRuntime(rt: ShaderRuntime): Promise<void> {
    if (!this.shaderLoader) return
    const projectId = rt.projectId
    const loaded = await this.shaderLoader(projectId)
    if (this.disposed || this.runtimes.get(rt.refId) !== rt || rt.projectId !== projectId) return
    if (!loaded.ok) {
      rt.markMissing(loaded.reason)
      return
    }
    if (loaded.assets) this.mergeTextureAssets(loaded.assets)
    rt.syncPayload(loaded.payload, this.toneMapping)
    this.syncCompileProgress()
  }

  private reapplyAllMeshMaterials(): void {
    const doc = this.activeDoc
    if (!doc) return
    this.ensureBuiltinMaterials()
    const clay = this.clayMat?.material
    const missing = this.missingMat?.material
    if (!clay || !missing) return

    this.missingAttrDiagnostics.clear()
    let anyAssignedAnimated = false

    for (const model of doc.models) {
      const inst = this.loadedModels.get(model.id)
      if (!inst) continue
      for (const m of inst.meshes.values()) {
        const target = resolveMeshAssignment(doc, model.id, m.path, m.slotKey)
        if (target === 'clay') {
          m.mesh.material = clay
          continue
        }
        const rt = this.runtimes.get(target)
        if (!rt || rt.status === 'missing') {
          m.mesh.material = missing
          continue
        }
        if (rt.requiredAttributes.length > 0) {
          const warnings = ensureGeometryCustomAttributes(
            m.geometry,
            m.name,
            m.path,
            model.id,
            rt.requiredAttributes,
          )
          if (warnings.length > 0) {
            const key = `${model.id}::${m.path}`
            this.missingAttrDiagnostics.set(key, warnings)
          }
        }
        if (rt.usesTime) anyAssignedAnimated = true
        // 编译期间保持旧材质或灰模兜底，杜绝画面闪烁
        if (rt.material) {
          m.mesh.material = rt.material
        } else if (m.mesh.material === missing) {
          m.mesh.material = clay
        }
      }
    }

    if (this.hasAnimatedShader.value !== anyAssignedAnimated) {
      this.hasAnimatedShader.value = anyAssignedAnimated
    }
  }

  private rebuildHighlightOverlay(): void {
    while (this.highlightGroup.children.length > 0) {
      this.highlightGroup.remove(this.highlightGroup.children[0]!)
    }
    const sel = this.activeSelection
    if (!sel) return
    const inst = this.loadedModels.get(sel.modelId)
    if (!inst || !inst.rootGroup.visible) return

    this.modelsRoot.updateMatrixWorld(true)

    const targetMeshes: LoadedModelMesh[] = []
    if (sel.kind === 'model') {
      targetMeshes.push(...inst.meshes.values())
    } else if (sel.kind === 'slot') {
      for (const m of inst.meshes.values()) {
        if (m.slotKey === sel.slotKey) targetMeshes.push(m)
      }
    } else if (sel.kind === 'mesh') {
      const hit = inst.meshes.get(sel.meshPath)
      if (hit) targetMeshes.push(hit)
    }

    for (const item of targetMeshes) {
      const overlay = new Mesh(item.geometry, this.highlightMaterial)
      overlay.matrixAutoUpdate = false
      overlay.matrix.copy(item.mesh.matrixWorld)
      overlay.renderOrder = 10
      this.highlightGroup.add(overlay)
    }
  }

  private rebuildDiagnostics(): void {
    const out: SceneDiagnostic[] = []
    const doc = this.activeDoc
    if (doc) {
      for (const model of doc.models) {
        if (this.missingBlobModels.has(model.id)) {
          out.push({
            code: 'blob-missing',
            modelId: model.id,
            message: `模型「${model.name}」的本地几何文件已缺失，大纲与分配关系仍已保留`,
          })
        }
        const inst = this.loadedModels.get(model.id)
        if (inst) {
          for (const d of inst.importDiagnostics) {
            out.push({ ...d, modelId: model.id })
          }
        }
      }
    }
    for (const list of this.missingAttrDiagnostics.values()) {
      out.push(...list)
    }
    this.diagnostics.value = out
  }

  private syncCompileProgress(): void {
    const statusMap: Record<string, { status: ShaderRuntimeStatus; error: string }> = {}
    let total = 0
    let done = 0
    let anyCompiling = false
    for (const [refId, rt] of this.runtimes) {
      statusMap[refId] = { status: rt.status, error: rt.errorMessage }
      if (rt.status !== 'missing') {
        total++
        if (rt.status === 'compiling') anyCompiling = true
        else done++
      }
    }
    this.runtimeStatuses.value = statusMap
    this.compilingTotal.value = total
    this.compilingDone.value = done
    this.isCompiling.value = anyCompiling
  }

  private applyCameraToThree(state: SceneCameraState, aspect: number): void {
    const cosPitch = Math.cos(state.pitch)
    const tx = state.target[0]
    const ty = state.target[1]
    const tz = state.target[2]
    this.camera.aspect = Math.max(0.1, aspect)
    this.camera.position.set(
      tx - state.distance * cosPitch * Math.sin(state.yaw),
      ty + state.distance * Math.sin(state.pitch),
      tz + state.distance * cosPitch * Math.cos(state.yaw),
    )
    this.camera.lookAt(tx, ty, tz)
    this.camera.updateProjectionMatrix()
    this.camera.updateMatrixWorld(true)
  }

  private markDirty(): void {
    this.dirty = true
    this.wake()
  }

  private stopRaf(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.lastAnimTime = 0
  }

  private wake(): void {
    if (this.disposed || this.rafId || !this.activeSurface || this.ctx.status.value !== 'ready') return
    this.rafId = window.requestAnimationFrame(now => {
      this.rafId = 0
      this.tick(now)
    })
  }

  private tick(now: number): void {
    if (this.disposed || !this.activeSurface || this.ctx.status.value !== 'ready') return

    const animated = this.hasAnimatedShader.value && this.playing
    if (animated) {
      if (this.lastAnimTime > 0) {
        const dt = Math.min(0.05, Math.max(0, (now - this.lastAnimTime) / 1000))
        this.seconds += dt
        for (const rt of this.runtimes.values()) {
          rt.setSeconds(this.seconds)
        }
      }
      this.lastAnimTime = now
      this.dirty = true
    } else {
      this.lastAnimTime = 0
    }

    if (this.dirty) {
      this.dirty = false
      const surface = this.activeSurface
      const camState = this.cameras[surface.slot]
      this.scene.background = this.ctx.envBackgroundTexture
      this.scene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * this.envIntensity
      this.applyCameraToThree(camState, surface.width / surface.height)
      // 同步选中线框覆盖的世界矩阵（模型 transform 变更后即时贴合）
      if (this.activeSelection) this.rebuildHighlightOverlay()

      this.ctx.renderCustomScene(surface.target, surface.width, surface.height, this.scene, this.camera, {
        toneMapping: this.toneMapping,
        exposure: this.exposure,
        envIntensity: this.envIntensity,
      })
    }

    if (animated || this.dirty) {
      this.wake()
    }
  }

  /** 获取当前场景时钟秒数（供动画播放条同步展示）。 */
  getCurrentSeconds(): number {
    return this.seconds
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopRaf()
    this.unsubRecovered?.()
    this.unsubRecovered = null
    this.stopStatusWatch?.()
    this.stopStatusWatch = null
    if (this.activeSurface) {
      this.ctx.detach(this.activeSurface.target)
      this.activeSurface = null
    }
    for (const inst of this.loadedModels.values()) {
      this.disposeModelInstance(inst)
    }
    this.loadedModels.clear()
    for (const rt of this.runtimes.values()) {
      rt.dispose()
    }
    this.runtimes.clear()
    this.disposeBuiltinMaterials()
    this.highlightMaterial.dispose()
    this.placeholderMaterial.dispose()
  }
}
