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
  AnimationMixer,
  Box3,
  Color,
  Float32BufferAttribute,
  Group,
  HalfFloatType,
  LoopOnce,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Raycaster,
  RenderTarget,
  RGBAFormat,
  Scene,
  SkinnedMesh,
  Sphere,
  Uint16BufferAttribute,
  UnsignedByteType,
  Vector2,
  type AnimationAction,
  type AnimationClip,
  type BufferGeometry,
  type CanvasTarget,
  type Node,
  type NodeMaterial,
  type Skeleton,
} from 'three/webgpu'
import { cloneMaterialUniformDef, type MaterialUniformDef } from '../../graph'
import { downloadBlob, sanitizeFileStem } from '../../utils/download'
import { getAssetBlob, putAssetBlob } from '../assets/AssetBlobStore'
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
import {
  disposeParsedModelAsset,
  ensureGeometryCustomAttributes,
  parseModelBlob,
  restoreModelRestPose,
  type ExtractedModelTexture,
  type ParsedModelAsset,
  type RestPoseNodeSnapshot,
} from './ModelImporter'
import {
  applySceneUniformOverrides,
  createDefaultSceneCamera,
  meshOverrideKey,
  resolveDragAffectedMeshes,
  resolveMeshAssignment,
  resolveModelAnimationState,
  slotAssignmentKey,
  type SceneCameraState,
  type SceneDiagnostic,
  type SceneDocument,
  type SceneModelAnimationClipInfo,
  type SceneModelAnimationState,
  type SceneModelEntry,
  type SceneSelection,
  type SceneShaderDragTarget,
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
  readonly sceneRoot: Group
  readonly skeletons: readonly Skeleton[]
  readonly restPose: readonly RestPoseNodeSnapshot[]
  readonly animations: readonly AnimationClip[]
  readonly clipInfos: readonly SceneModelAnimationClipInfo[]
  readonly mixer: AnimationMixer | null
  activeAction: AnimationAction | null
  activeClipIndex: number
  animState: SceneModelAnimationState
  animTime: number
  clipFinished: boolean
  scrubbing: boolean
  boundsDirty: boolean
  readonly center: [number, number, number]
  readonly radius: number
  readonly meshes: Map<string, LoadedModelMesh>
  readonly importDiagnostics: Omit<SceneDiagnostic, 'modelId'>[]
}

/** 单个模型的实时动画播放进度快照（供底部播放条与检查器同步滑块与时间读数）。 */
export interface SceneModelPlaybackSnapshot {
  readonly clipIndex: number
  readonly time: number
  readonly duration: number
  readonly playing: boolean
  readonly finished: boolean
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
  /** 各已加载模型内置动画片段清单（仅收录至少包含 1 段动画的模型 ID）。 */
  readonly modelAnimations: Ref<Readonly<Record<string, readonly SceneModelAnimationClipInfo[]>>> =
    shallowRef({})
  readonly runtimeStatuses: Ref<Readonly<Record<string, { status: ShaderRuntimeStatus; error: string }>>> =
    shallowRef({})
  /** 各引用着色器（按 `refId` 索引）声明的自定义 Uniform 定义清单，供场景检查器渲染控制面板。 */
  readonly shaderUniformDefs: Ref<Readonly<Record<string, readonly MaterialUniformDef[]>>> = shallowRef({})
  /** 各引用着色器（按 `refId` 索引）自带的项目贴图资产元数据，供贴图 Uniform 覆盖下拉复用。 */
  readonly shaderAssets: Ref<Readonly<Record<string, Readonly<Record<string, TextureAssetRecord>>>>> =
    shallowRef({})
  readonly diagnostics: Ref<readonly SceneDiagnostic[]> = shallowRef([])

  private readonly ctx: GPUContext
  private readonly sharedAssets: TextureAssetStore
  private readonly ownsAssets: boolean
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(38, 1, 0.05, 160)
  private readonly raycaster = new Raycaster()

  private readonly modelsRoot = new Group()
  private readonly highlightGroup = new Group()
  private readonly highlightMaterial: MeshBasicNodeMaterial
  private readonly dragPreviewMaterial: MeshBasicNodeMaterial
  private readonly placeholderMaterial: MeshBasicNodeMaterial

  private clayMat: { material: NodeMaterial; store: UniformStore } | null = null
  private missingMat: { material: NodeMaterial; store: UniformStore } | null = null
  private clayCompiledToneMapping: ToneMappingMode | null = null

  private readonly loadedModels = new Map<string, LoadedModelInstance>()
  private readonly loadingModelBlobs = new Map<string, Promise<void>>()
  private readonly missingBlobModels = new Set<string>()
  private readonly runtimes = new Map<string, ShaderRuntime>()
  /** 仅当某个材质槽设置了独立 `slotUniformOverrides` 时按需创建的槽位专属运行时（键为 `${slotKey}::${refId}`）。 */
  private readonly slotRuntimes = new Map<string, ShaderRuntime>()
  /** 每个引用着色器最新加载的原始负载（未叠加场景 Uniform 覆盖），供引用级与槽位级覆盖实时合并。 */
  private readonly basePayloads = new Map<string, ShaderProjectPayload>()
  private readonly shaderAssetsByRef = new Map<string, Readonly<Record<string, TextureAssetRecord>>>()
  private readonly combinedAssets: Record<string, TextureAssetRecord> = {}
  private readonly missingAttrDiagnostics = new Map<string, SceneDiagnostic[]>()

  private activeDoc: SceneDocument | null = null
  private activeSelection: SceneSelection = null
  private shaderDragActive = false
  private activeDragPreview: SceneShaderDragTarget | null = null
  private activeSurface: AttachedSceneSurface | null = null
  private shaderLoader: SceneShaderLoader | null = null
  private legacyModelTexturesHandler:
    | ((modelId: string, modelBlobId: string, textures: readonly ExtractedModelTexture[]) => void)
    | null = null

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
    this.ownsAssets = !sharedAssets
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

    this.dragPreviewMaterial = new MeshBasicNodeMaterial()
    this.dragPreviewMaterial.color = new Color('#34d399')
    this.dragPreviewMaterial.wireframe = true
    this.dragPreviewMaterial.transparent = true
    this.dragPreviewMaterial.opacity = 0.85
    this.dragPreviewMaterial.depthTest = true
    this.dragPreviewMaterial.depthWrite = false
    this.dragPreviewMaterial.toneMapped = false

    this.placeholderMaterial = new MeshBasicNodeMaterial()
    this.placeholderMaterial.color = new Color('#8c949e')
    this.placeholderMaterial.toneMapped = false

    this.unsubRecovered = this.ctx.onRecovered(() => {
      this.scene.background = this.ctx.envBackgroundTexture
      if (this.ownsAssets) this.sharedAssets.markAllNeedsUpdate()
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
      for (const rt of this.allRuntimes()) {
        rt.handleDeviceRecovered(this.toneMapping)
      }
      this.reapplyAllMeshMaterials()
      this.markDirty()
    })

    this.stopStatusWatch = watch(this.ctx.status, status => {
      if (status === 'ready') {
        this.scene.background = this.ctx.envBackgroundTexture
        this.ensureBuiltinMaterials()
        for (const rt of this.allRuntimes()) {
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

  private *allRuntimes(): IterableIterator<ShaderRuntime> {
    yield* this.runtimes.values()
    yield* this.slotRuntimes.values()
  }

  /** 注册按项目 ID 加载着色器数据的异步读取器（由 `editor/scene/` 注入）。 */
  setShaderLoader(loader: SceneShaderLoader): void {
    this.shaderLoader = loader
  }

  /** 注册旧版场景模型的贴图补全回调（加载历史无 `textures` 字段模型时按需回填贴图元数据与缓存）。 */
  setLegacyModelTexturesHandler(
    handler: ((modelId: string, modelBlobId: string, textures: readonly ExtractedModelTexture[]) => void) | null,
  ): void {
    this.legacyModelTexturesHandler = handler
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
    for (const rt of this.allRuntimes()) {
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
    for (const rt of this.allRuntimes()) {
      rt.setSeconds(seconds)
    }
    this.markDirty()
  }

  setSeconds(seconds: number): void {
    if (Object.is(this.seconds, seconds)) return
    this.seconds = seconds
    for (const rt of this.allRuntimes()) {
      rt.setSeconds(seconds)
    }
    if (this.hasAnimatedShader.value) {
      this.markDirty()
    }
  }

  /** 获取指定模型当前内置动画的实时进度快照（无内置动画或尚未加载时返回 `null`）。 */
  getModelAnimationProgress(modelId: string): SceneModelPlaybackSnapshot | null {
    const inst = this.loadedModels.get(modelId)
    if (!inst || inst.clipInfos.length === 0) return null
    const clip = inst.activeClipIndex >= 0 ? inst.animations[inst.activeClipIndex] : undefined
    const duration = clip && Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0
    const isRunning =
      inst.activeClipIndex >= 0 &&
      duration > 1e-5 &&
      inst.animState.playing &&
      !inst.clipFinished
    return {
      clipIndex: inst.activeClipIndex,
      time: Math.max(0, Math.min(duration, inst.animTime)),
      duration,
      playing: isRunning,
      finished: inst.clipFinished,
    }
  }

  /** 将指定模型的内置动画精确跳转到目标秒数（支持暂停态实时拖动时间轴预览）。 */
  seekModelAnimation(modelId: string, timeSec: number): void {
    const inst = this.loadedModels.get(modelId)
    if (!inst || !inst.mixer || inst.activeClipIndex < 0) return
    const clip = inst.animations[inst.activeClipIndex]
    const duration = clip && Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0
    const clamped =
      duration > 0 && Number.isFinite(timeSec) ? Math.max(0, Math.min(duration, timeSec)) : 0
    inst.animTime = clamped
    inst.clipFinished = !inst.animState.loop && duration > 1e-5 && clamped >= duration - 1e-4
    this.applyModelAnimationPose(inst)
    this.markDirty()
  }

  /** 将指定模型的当前动画归零并清除播完结束标记（用于点击重播或复位到首帧）。 */
  restartModelAnimation(modelId: string): void {
    const inst = this.loadedModels.get(modelId)
    if (!inst || !inst.mixer || inst.activeClipIndex < 0) return
    inst.animTime = 0
    inst.clipFinished = false
    this.applyModelAnimationPose(inst)
    this.lastAnimTime = 0
    this.markDirty()
  }

  /** 标记用户是否正在拖动模型动画时间轴滑块（拖动期间暂停该模型自动推进，松手后平滑衔接）。 */
  setModelAnimationScrubbing(modelId: string, scrubbing: boolean): void {
    const inst = this.loadedModels.get(modelId)
    if (!inst || inst.scrubbing === scrubbing) return
    inst.scrubbing = scrubbing
    if (!scrubbing) {
      this.lastAnimTime = 0
      if (this.hasRunningModelAnimation()) {
        this.wake()
      }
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
    this.syncCombinedTextureAssets()
    this.reconcileSlotRuntimes(doc)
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
    this.applyModelAnimationConfig(inst, model, true)
    this.syncModelAnimationsRef()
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
    let matched = false
    for (const rt of this.runtimes.values()) {
      if (rt.projectId !== projectId) continue
      matched = true
      this.basePayloads.set(rt.refId, payload)
      if (assets) this.shaderAssetsByRef.set(rt.refId, { ...assets })
      else this.shaderAssetsByRef.delete(rt.refId)
    }
    if (matched) {
      this.syncCombinedTextureAssets()
      for (const rt of this.runtimes.values()) {
        if (rt.projectId !== projectId) continue
        const refEntry = this.activeDoc?.shaderRefs.find(r => r.refId === rt.refId)
        const effectivePayload: ShaderProjectPayload = {
          ...payload,
          uniforms: applySceneUniformOverrides(payload.uniforms, refEntry?.uniformOverrides),
        }
        rt.syncPayload(effectivePayload, this.toneMapping, { alreadyResolved: true })
      }
      this.syncShaderMetaRefs()
      if (this.activeDoc) {
        this.reconcileSlotRuntimes(this.activeDoc, true)
      }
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
        this.basePayloads.delete(rt.refId)
        this.shaderAssetsByRef.delete(rt.refId)
        rt.markMissing(loaded.reason)
      } else {
        if (loaded.assets) {
          this.shaderAssetsByRef.set(rt.refId, { ...loaded.assets })
        } else {
          this.shaderAssetsByRef.delete(rt.refId)
        }
        this.basePayloads.set(rt.refId, loaded.payload)
      }
    }
    this.syncCombinedTextureAssets()
    if (loaded.ok) {
      for (const rt of matching) {
        if (this.runtimes.get(rt.refId) !== rt) continue
        const refEntry = this.activeDoc?.shaderRefs.find(r => r.refId === rt.refId)
        const effectivePayload: ShaderProjectPayload = {
          ...loaded.payload,
          uniforms: applySceneUniformOverrides(loaded.payload.uniforms, refEntry?.uniformOverrides),
        }
        rt.syncPayload(effectivePayload, this.toneMapping)
      }
    }
    this.syncShaderMetaRefs()
    if (this.activeDoc) {
      this.reconcileSlotRuntimes(this.activeDoc)
      this.reapplyAllMeshMaterials()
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

  /**
   * 设置拖放着色器时的实时预览目标，仅高亮此次拖放真正会生效的网格线框。
   * 当 `dragActive` 为 `true` 时会暂时抑制常规选中线框，避免旧选中项与待生效目标混淆。
   */
  setShaderDragPreview(target: SceneShaderDragTarget | null, dragActive = target !== null): void {
    const nextActive = dragActive || target !== null
    if (this.shaderDragActive === nextActive && isSameDragOverlayTarget(this.activeDragPreview, target)) {
      return
    }
    this.shaderDragActive = nextActive
    this.activeDragPreview = target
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
      const needBoundsSync = inst.boundsDirty
      for (const m of inst.meshes.values()) {
        if (needBoundsSync && m.mesh instanceof SkinnedMesh) {
          m.mesh.computeBoundingSphere()
        }
        pickables.push(m.mesh)
      }
      if (needBoundsSync) inst.boundsDirty = false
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

  private syncCombinedTextureAssets(): void {
    const next: Record<string, TextureAssetRecord> = {}
    for (const recMap of this.shaderAssetsByRef.values()) {
      for (const [id, rec] of Object.entries(recMap)) {
        next[id] = { ...rec }
      }
    }
    if (this.activeDoc?.assets) {
      for (const [id, rec] of Object.entries(this.activeDoc.assets)) {
        next[id] = { ...rec }
      }
    }
    for (const key of Object.keys(this.combinedAssets)) {
      if (!Object.hasOwn(next, key)) delete this.combinedAssets[key]
    }
    for (const [id, rec] of Object.entries(next)) {
      this.combinedAssets[id] = rec
    }
    this.sharedAssets.syncAssets(this.combinedAssets)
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
    let removedAny = false
    for (const [id, inst] of this.loadedModels) {
      if (!keepIds.has(id)) {
        this.disposeModelInstance(inst)
        this.loadedModels.delete(id)
        removedAny = true
      }
    }
    for (const id of [...this.missingBlobModels]) {
      if (!keepIds.has(id)) this.missingBlobModels.delete(id)
    }

    for (const model of models) {
      const existing = this.loadedModels.get(model.id)
      if (existing && existing.modelBlobId === model.modelBlobId) {
        this.applyModelTransform(existing, model)
        this.applyModelAnimationConfig(existing, model)
        continue
      }
      if (existing) {
        this.disposeModelInstance(existing)
        this.loadedModels.delete(model.id)
        removedAny = true
      }
      void this.loadModelFromStore(model)
    }

    if (removedAny) {
      this.syncModelAnimationsRef()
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
          disposeParsedModelAsset(parsed)
          return
        }
        const latestModel = this.activeDoc?.models.find(m => m.id === model.id)
        if (!latestModel || latestModel.modelBlobId !== model.modelBlobId) {
          disposeParsedModelAsset(parsed)
          return
        }
        // 若本地 AssetBlobStore 缺失某张模型内置贴图的二进制缓存，则从 .glb 解析结果自动无损回填
        if (latestModel.textures && latestModel.textures.length > 0 && parsed.textures.length > 0) {
          const bySource = new Map(parsed.textures.map(t => [t.sourceKey, t.blob]))
          const restoredBlobs = new Map<string, Blob>()
          for (const texEntry of latestModel.textures) {
            const existingBlob = await getAssetBlob(texEntry.assetId)
            if (!existingBlob) {
              const recovered = bySource.get(texEntry.sourceKey)
              if (recovered) {
                await putAssetBlob(texEntry.assetId, recovered)
                restoredBlobs.set(texEntry.assetId, recovered)
              }
            }
          }
          if (restoredBlobs.size > 0 && !this.disposed) {
            const nextCombined: Record<string, TextureAssetRecord> = { ...this.combinedAssets }
            for (const [assetId, recoveredBlob] of restoredBlobs) {
              const rec = nextCombined[assetId]
              if (rec) nextCombined[assetId] = { ...rec, blob: recoveredBlob }
            }
            this.sharedAssets.syncAssets(nextCombined)
          }
        } else if (latestModel.textures === undefined && parsed.textures.length > 0) {
          this.legacyModelTexturesHandler?.(latestModel.id, latestModel.modelBlobId, parsed.textures)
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
    normGroup.add(parsed.sceneRoot)

    const meshes = new Map<string, LoadedModelMesh>()
    const initialMat = this.clayMat?.material ?? this.placeholderMaterial

    for (const pm of parsed.parsedMeshes) {
      pm.mesh.material = initialMat
      pm.mesh.name = pm.name
      pm.mesh.userData = { modelId: model.id, meshPath: pm.path, slotKey: pm.slotKey }
      meshes.set(pm.path, {
        path: pm.path,
        name: pm.name,
        slotKey: pm.slotKey,
        mesh: pm.mesh,
        geometry: pm.geometry,
      })
    }

    const hasAnimation = parsed.animations.length > 0
    const mixer = hasAnimation ? new AnimationMixer(parsed.sceneRoot) : null

    return {
      modelId: model.id,
      modelBlobId: model.modelBlobId,
      rootGroup,
      normGroup,
      sceneRoot: parsed.sceneRoot,
      skeletons: parsed.skeletons,
      restPose: parsed.restPose,
      animations: parsed.animations,
      clipInfos: parsed.animationClips,
      mixer,
      activeAction: null,
      activeClipIndex: -2,
      animState: resolveModelAnimationState(model.animation),
      animTime: 0,
      clipFinished: false,
      scrubbing: false,
      boundsDirty: false,
      center: parsed.center,
      radius: parsed.radius,
      meshes,
      importDiagnostics: parsed.diagnostics,
    }
  }

  private syncModelAnimationsRef(): void {
    const next: Record<string, readonly SceneModelAnimationClipInfo[]> = {}
    for (const [id, inst] of this.loadedModels) {
      if (inst.clipInfos.length > 0) {
        next[id] = inst.clipInfos
      }
    }
    this.modelAnimations.value = next
  }

  /** 将场景文档中的模型动画配置同步到运行时 `AnimationMixer`（切换片段时复位绑定姿势，调速/启停时保持当前帧）。 */
  private applyModelAnimationConfig(
    inst: LoadedModelInstance,
    model: SceneModelEntry,
    forceApply = false,
  ): void {
    const next = resolveModelAnimationState(model.animation)
    if (inst.animations.length === 0 || !inst.mixer) {
      inst.activeClipIndex = -1
      inst.animState = { ...next, clipIndex: -1 }
      return
    }

    const targetClipIndex = next.clipIndex >= inst.animations.length ? 0 : next.clipIndex
    const prevState = inst.animState
    const clipChanged = forceApply || targetClipIndex !== inst.activeClipIndex
    inst.animState = { ...next, clipIndex: targetClipIndex }

    if (clipChanged) {
      inst.mixer.stopAllAction()
      restoreModelRestPose(inst.sceneRoot, inst.restPose, inst.skeletons)
      inst.activeAction = null
      inst.activeClipIndex = targetClipIndex
      inst.animTime = 0
      inst.clipFinished = false
      inst.boundsDirty = true

      if (targetClipIndex >= 0) {
        const clip = inst.animations[targetClipIndex]
        if (clip) {
          const action = inst.mixer.clipAction(clip)
          action.reset()
          action.setLoop(LoopOnce, 1)
          action.clampWhenFinished = true
          action.play()
          inst.activeAction = action
          this.applyModelAnimationPose(inst)
        }
      }
      return
    }

    if (next.loop && !prevState.loop) {
      inst.clipFinished = false
    }
    if (next.playing && !prevState.playing && inst.clipFinished && targetClipIndex >= 0) {
      inst.animTime = 0
      inst.clipFinished = false
      this.applyModelAnimationPose(inst)
    }
  }

  /** 按 `inst.animTime` 精确采样当前活动动画片段并刷新骨骼矩阵与包围球脏标记。 */
  private applyModelAnimationPose(inst: LoadedModelInstance): void {
    if (!inst.mixer || !inst.activeAction || inst.activeClipIndex < 0) return
    const clip = inst.animations[inst.activeClipIndex]
    if (!clip) return
    const duration = Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0
    const t = duration > 0 ? Math.max(0, Math.min(duration, inst.animTime)) : 0
    inst.activeAction.enabled = true
    inst.activeAction.paused = false
    inst.activeAction.timeScale = 1
    inst.mixer.setTime(t)
    inst.sceneRoot.updateMatrixWorld(true)
    for (const skel of inst.skeletons) {
      skel.update()
    }
    inst.boundsDirty = true
  }

  private hasRunningModelAnimation(): boolean {
    for (const inst of this.loadedModels.values()) {
      if (!inst.rootGroup.visible || !inst.mixer || !inst.activeAction) continue
      if (inst.activeClipIndex < 0 || !inst.animState.playing || inst.clipFinished || inst.scrubbing) {
        continue
      }
      const clip = inst.animations[inst.activeClipIndex]
      if (clip && Number.isFinite(clip.duration) && clip.duration > 1e-5) {
        return true
      }
    }
    return false
  }

  private advanceModelAnimations(dt: number): void {
    for (const inst of this.loadedModels.values()) {
      if (!inst.rootGroup.visible || !inst.mixer || !inst.activeAction) continue
      if (inst.activeClipIndex < 0 || !inst.animState.playing || inst.clipFinished || inst.scrubbing) {
        continue
      }
      const clip = inst.animations[inst.activeClipIndex]
      const duration = clip && Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0
      if (duration <= 1e-5) continue

      inst.animTime += dt * inst.animState.speed
      if (inst.animState.loop) {
        inst.animTime = ((inst.animTime % duration) + duration) % duration
      } else if (inst.animTime >= duration) {
        inst.animTime = duration
        inst.clipFinished = true
      }
      this.applyModelAnimationPose(inst)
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
    if (inst.mixer) {
      inst.mixer.stopAllAction()
      inst.mixer.uncacheRoot(inst.sceneRoot)
    }
    this.modelsRoot.remove(inst.rootGroup)
    const geometries = new Set<BufferGeometry>()
    for (const m of inst.meshes.values()) {
      geometries.add(m.geometry)
    }
    for (const geo of geometries) {
      geo.dispose()
    }
    for (const skel of inst.skeletons) {
      skel.dispose()
    }
    inst.meshes.clear()
  }

  private syncShaderMetaRefs(): void {
    const nextDefs: Record<string, readonly MaterialUniformDef[]> = {}
    for (const [refId, payload] of this.basePayloads) {
      nextDefs[refId] = (payload.uniforms ?? []).map(cloneMaterialUniformDef)
    }
    this.shaderUniformDefs.value = nextDefs

    const nextAssets: Record<string, Readonly<Record<string, TextureAssetRecord>>> = {}
    for (const [refId, recMap] of this.shaderAssetsByRef) {
      nextAssets[refId] = recMap
    }
    this.shaderAssets.value = nextAssets
  }

  private reconcileShaderRefs(doc: SceneDocument): void {
    const keepRefIds = new Set(doc.shaderRefs.map(r => r.refId))
    let metaChanged = false
    for (const [refId, rt] of this.runtimes) {
      if (!keepRefIds.has(refId)) {
        rt.dispose()
        this.runtimes.delete(refId)
        this.basePayloads.delete(refId)
        this.shaderAssetsByRef.delete(refId)
        metaChanged = true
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
          if (projectChanged) {
            this.basePayloads.delete(refEntry.refId)
            this.shaderAssetsByRef.delete(refEntry.refId)
            metaChanged = true
          }
          void this.loadShaderIntoRuntime(existing)
        } else {
          const basePayload = this.basePayloads.get(refEntry.refId)
          if (basePayload) {
            existing.syncPayload(
              {
                ...basePayload,
                uniforms: applySceneUniformOverrides(basePayload.uniforms, refEntry.uniformOverrides),
              },
              this.toneMapping,
            )
          }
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

    if (metaChanged) {
      this.syncShaderMetaRefs()
    }
  }

  /** 为设置了材质槽级 Uniform 覆盖的槽位按需创建、同步或回收独立 `ShaderRuntime`。 */
  private reconcileSlotRuntimes(doc: SceneDocument, alreadyResolved = false): void {
    const neededKeys = new Set<string>()
    const refById = new Map(doc.shaderRefs.map(r => [r.refId, r]))
    const allSlotOverrides = doc.slotUniformOverrides ?? {}

    for (const [sKey, slotOvMap] of Object.entries(allSlotOverrides)) {
      if (!slotOvMap || Object.keys(slotOvMap).length === 0) continue
      const refId = doc.slotAssignments[sKey]
      if (!refId) continue
      const refEntry = refById.get(refId)
      if (!refEntry) continue
      const basePayload = this.basePayloads.get(refId)
      if (!basePayload || !basePayload.uniforms || basePayload.uniforms.length === 0) continue

      const hasMatchingOverride = basePayload.uniforms.some(u => Object.hasOwn(slotOvMap, u.id))
      if (!hasMatchingOverride) continue

      const rtKey = `${sKey}::${refId}`
      neededKeys.add(rtKey)
      let slotRt = this.slotRuntimes.get(rtKey)
      if (!slotRt) {
        slotRt = new ShaderRuntime(rtKey, refEntry.projectId, refEntry.output, this.ctx, this.sharedAssets, {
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
        slotRt.setSeconds(this.seconds)
        this.slotRuntimes.set(rtKey, slotRt)
      } else {
        slotRt.projectId = refEntry.projectId
        slotRt.output = refEntry.output
      }

      slotRt.syncPayload(
        {
          ...basePayload,
          uniforms: applySceneUniformOverrides(basePayload.uniforms, refEntry.uniformOverrides, slotOvMap),
        },
        this.toneMapping,
        { alreadyResolved },
      )
    }

    for (const [rtKey, rt] of this.slotRuntimes) {
      if (!neededKeys.has(rtKey)) {
        rt.dispose()
        this.slotRuntimes.delete(rtKey)
      }
    }
  }

  private async loadShaderIntoRuntime(rt: ShaderRuntime): Promise<void> {
    if (!this.shaderLoader) return
    const projectId = rt.projectId
    const loaded = await this.shaderLoader(projectId)
    if (this.disposed || this.runtimes.get(rt.refId) !== rt || rt.projectId !== projectId) return
    if (!loaded.ok) {
      this.basePayloads.delete(rt.refId)
      this.shaderAssetsByRef.delete(rt.refId)
      this.syncCombinedTextureAssets()
      this.syncShaderMetaRefs()
      rt.markMissing(loaded.reason)
      return
    }
    if (loaded.assets) {
      this.shaderAssetsByRef.set(rt.refId, { ...loaded.assets })
    } else {
      this.shaderAssetsByRef.delete(rt.refId)
    }
    this.syncCombinedTextureAssets()
    this.basePayloads.set(rt.refId, loaded.payload)
    this.syncShaderMetaRefs()
    const refEntry = this.activeDoc?.shaderRefs.find(r => r.refId === rt.refId)
    rt.syncPayload(
      {
        ...loaded.payload,
        uniforms: applySceneUniformOverrides(loaded.payload.uniforms, refEntry?.uniformOverrides),
      },
      this.toneMapping,
    )
    if (this.activeDoc) {
      this.reconcileSlotRuntimes(this.activeDoc)
      this.reapplyAllMeshMaterials()
    }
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
        const meshOv = doc.meshOverrides[meshOverrideKey(model.id, m.path)]
        const target = resolveMeshAssignment(doc, model.id, m.path, m.slotKey)
        if (target === 'clay') {
          m.mesh.material = clay
          continue
        }
        const slotKey = slotAssignmentKey(model.id, m.slotKey)
        const slotRt = !meshOv ? this.slotRuntimes.get(`${slotKey}::${target}`) : undefined
        const baseRt = this.runtimes.get(target)
        const rt = slotRt ?? baseRt
        if (!rt || rt.status === 'missing') {
          m.mesh.material = missing
          continue
        }
        if (rt.requiredBuiltinAttributes.length > 0) {
          ensureFallbackBuiltinAttributes(m.geometry, rt.requiredBuiltinAttributes)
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
        // 编译期间优先保留槽位材质或回退至基础着色器材质，杜绝画面闪烁
        if (rt.material) {
          m.mesh.material = rt.material
        } else if (slotRt && baseRt?.material) {
          m.mesh.material = baseRt.material
        } else if (m.mesh.material === missing) {
          m.mesh.material = clay
        }
      }
    }

    if (this.hasAnimatedShader.value !== anyAssignedAnimated) {
      this.hasAnimatedShader.value = anyAssignedAnimated
    }
  }

  private createHighlightOverlayMesh(item: LoadedModelMesh, material: MeshBasicNodeMaterial, renderOrder: number): Mesh {
    let overlay: Mesh
    if (item.mesh instanceof SkinnedMesh) {
      const skinned = new SkinnedMesh(item.geometry, material)
      skinned.bindMode = item.mesh.bindMode
      skinned.bindMatrix.copy(item.mesh.bindMatrix)
      skinned.bindMatrixInverse.copy(item.mesh.bindMatrixInverse)
      skinned.skeleton = item.mesh.skeleton
      skinned.morphTargetInfluences = item.mesh.morphTargetInfluences
      skinned.morphTargetDictionary = item.mesh.morphTargetDictionary
      skinned.frustumCulled = false
      overlay = skinned
    } else {
      overlay = new Mesh(item.geometry, material)
      overlay.morphTargetInfluences = item.mesh.morphTargetInfluences
      overlay.morphTargetDictionary = item.mesh.morphTargetDictionary
    }
    overlay.matrixAutoUpdate = false
    overlay.matrix.copy(item.mesh.matrixWorld)
    overlay.matrixWorld.copy(item.mesh.matrixWorld)
    overlay.renderOrder = renderOrder
    return overlay
  }

  private rebuildHighlightOverlay(): void {
    while (this.highlightGroup.children.length > 0) {
      this.highlightGroup.remove(this.highlightGroup.children[0]!)
    }

    // 1. 拖放着色器态：优先展示将要生效的网格线框；若悬停在空白区则暂时隐藏常规选中线框避免误导
    if (this.shaderDragActive || this.activeDragPreview) {
      const target = this.activeDragPreview
      const doc = this.activeDoc
      if (!target || !doc) return
      const inst = this.loadedModels.get(target.modelId)
      if (!inst || !inst.rootGroup.visible) return

      const { affectedPaths } = resolveDragAffectedMeshes(doc, target)
      if (affectedPaths.length === 0) return

      this.modelsRoot.updateMatrixWorld(true)
      this.dragPreviewMaterial.color.set(target.color || '#34d399')

      for (const meshPath of affectedPaths) {
        const item = inst.meshes.get(meshPath)
        if (!item) continue
        this.highlightGroup.add(this.createHighlightOverlayMesh(item, this.dragPreviewMaterial, 11))
      }
      return
    }

    // 2. 常规态：展示当前选中项的线框描边高亮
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
      this.highlightGroup.add(this.createHighlightOverlayMesh(item, this.highlightMaterial, 10))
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
    for (const rt of this.slotRuntimes.values()) {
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

    const shaderAnimated = this.hasAnimatedShader.value && this.playing
    const modelAnimated = this.hasRunningModelAnimation()
    const animated = shaderAnimated || modelAnimated
    if (animated) {
      if (this.lastAnimTime > 0) {
        const dt = Math.min(0.05, Math.max(0, (now - this.lastAnimTime) / 1000))
        if (shaderAnimated) {
          this.seconds += dt
          for (const rt of this.allRuntimes()) {
            rt.setSeconds(this.seconds)
          }
        }
        if (modelAnimated) {
          this.advanceModelAnimations(dt)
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
      // 同步选中或拖放预览线框覆盖的世界矩阵（模型 transform 或骨骼动画变更后即时贴合）
      if (this.activeDragPreview || (!this.shaderDragActive && this.activeSelection)) {
        this.rebuildHighlightOverlay()
      }

      this.ctx.renderCustomScene(surface.target, surface.width, surface.height, this.scene, this.camera, {
        toneMapping: this.toneMapping,
        exposure: this.exposure,
        envIntensity: this.envIntensity,
      })
    }

    if (shaderAnimated || this.hasRunningModelAnimation() || this.dirty) {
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
    this.modelAnimations.value = {}
    for (const rt of this.runtimes.values()) {
      rt.dispose()
    }
    this.runtimes.clear()
    for (const rt of this.slotRuntimes.values()) {
      rt.dispose()
    }
    this.slotRuntimes.clear()
    this.basePayloads.clear()
    this.shaderAssetsByRef.clear()
    this.shaderUniformDefs.value = {}
    this.shaderAssets.value = {}
    this.disposeBuiltinMaterials()
    if (this.ownsAssets) {
      this.sharedAssets.dispose()
    }
    this.highlightMaterial.dispose()
    this.dragPreviewMaterial.dispose()
    this.placeholderMaterial.dispose()
  }
}

/** 为静态网格静默补全着色器显式引用的内置属性（如 `skinIndex`/`skinWeight`/`color`/`uv1..3`），蒙皮网格保留原始真实骨骼权重不变。 */
function ensureFallbackBuiltinAttributes(
  geometry: BufferGeometry,
  required: readonly { readonly name: string; readonly type: string }[],
): void {
  const count = geometry.getAttribute('position')?.count ?? 0
  if (count <= 0) return
  for (const attr of required) {
    if (geometry.getAttribute(attr.name)) continue
    if (attr.name === 'uv1' || attr.name === 'uv2' || attr.name === 'uv3') {
      const uv0 = geometry.getAttribute('uv')
      if (uv0) {
        geometry.setAttribute(attr.name, uv0)
      } else {
        geometry.setAttribute(attr.name, new Float32BufferAttribute(new Float32Array(count * 2), 2))
      }
    } else if (attr.name === 'color') {
      geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3))
    } else if (attr.name === 'skinIndex') {
      geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4))
    } else if (attr.name === 'skinWeight') {
      const weights = new Float32Array(count * 4)
      for (let i = 0; i < count; i++) weights[i * 4] = 1
      geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
    }
  }
}

/** 比较两次拖放预览目标是否对应同一套待生效网格与线框色（槽位模式下仅看 modelId/slotKey/color，避免同槽内移动反复重绘）。 */
function isSameDragOverlayTarget(
  a: SceneShaderDragTarget | null,
  b: SceneShaderDragTarget | null,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind !== b.kind || a.modelId !== b.modelId || a.slotKey !== b.slotKey || a.color !== b.color) {
    return false
  }
  if (a.kind === 'mesh' && b.kind === 'mesh') {
    return a.meshPath === b.meshPath
  }
  return true
}
