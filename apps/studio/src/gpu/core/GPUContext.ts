/**
 * 全局唯一的 WebGPU 渲染器与双场景（2D 正交 + 3D 透视 HDR 背景）设备上下文。
 * 管理多画布 `CanvasTarget` 挂载与绘制、共享三维切线几何体、PMREM 环境贴图、离屏串行预编译、
 * 离屏导出渲染目标以及设备丢失后的自动指数退避恢复。
 */

import { ref, type Ref } from 'vue'
import {
  BufferGeometry,
  CanvasTarget,
  Mesh,
  MeshBasicNodeMaterial,
  NodeMaterial,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  WebGPUCoordinateSystem,
  WebGPURenderer,
  type Camera,
  type CubeRenderTarget,
} from 'three/webgpu'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  is3DPreviewMode,
  type GPUStatus,
  type PreviewMode,
  type SurfaceDrawOptions,
  type ToneMappingMode,
} from '../types'
import { PreviewGeometrySet } from './PreviewGeometries'
import { BASE_ENV_BACKGROUND_INTENSITY, StudioEnvironment } from './StudioEnvironment'
import { toThreeToneMapping } from './ToneMapping'

/** 单例 WebGPU 渲染上下文管理器。 */
export class GPUContext {
  readonly status: Ref<GPUStatus> = ref('initializing')
  readonly lastError: Ref<string> = ref('')
  /** 设备生命周期代次；每次重建渲染器递增，用于丢弃过期异步编译/回读任务。 */
  epoch = 0

  renderer: WebGPURenderer | null = null
  private defaultTarget: CanvasTarget | null = null

  private readonly geometries = new PreviewGeometrySet()
  private readonly environment = new StudioEnvironment()
  private readonly starterMaterial = new MeshBasicNodeMaterial()

  // 1. 2D 正交与非受光球体预览场景
  private readonly orthoScene = new Scene()
  private readonly orthoCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly orthoMesh: Mesh<BufferGeometry, NodeMaterial>

  // 2. 3D 透视与 HDR 背景预览场景（光照由纯 TSL `MaterialLighting` 独立求值，不挂载冗余场景灯光）
  private readonly pbrScene = new Scene()
  private readonly perspCamera = new PerspectiveCamera(38, 1, 0.1, 40)
  private readonly pbrMesh: Mesh<BufferGeometry, NodeMaterial>

  // 3. 2D 与 3D 离屏异步预编译场景（保持与实际绘制场景一致的背景/几何体属性签名）
  private readonly orthoCompileScene = new Scene()
  private readonly orthoCompileCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly orthoCompileMesh: Mesh<BufferGeometry, NodeMaterial>

  private readonly pbrCompileScene = new Scene()
  private readonly pbrCompileCamera = new PerspectiveCamera(38, 1, 0.1, 40)
  private readonly pbrCompileMesh: Mesh<BufferGeometry, NodeMaterial>

  /** 串行化共享离屏编译场景上的 `compileAsync`，杜绝并发修改共享 mesh 材质与 `toneMapping` 的竞态。 */
  private compileQueue: Promise<void> = Promise.resolve()

  private readonly recoveryListeners = new Set<() => void>()
  private consecutiveFailures = 0
  private recoveringPromise: Promise<void> | null = null
  private disposed = false

  /** 创建绑定到当前活动 HDR PMREM 纹理并乘以全局环境强度的 TSL 采样节点。 */
  readonly samplePmrem = this.environment.samplePmrem

  constructor() {
    this.orthoCamera.position.z = 3
    this.orthoCompileCamera.position.z = 3
    this.orthoMesh = new Mesh<BufferGeometry, NodeMaterial>(this.geometries.plane, this.starterMaterial)
    this.orthoScene.add(this.orthoMesh)

    this.orthoCompileMesh = new Mesh<BufferGeometry, NodeMaterial>(this.geometries.plane, this.starterMaterial)
    this.orthoCompileScene.add(this.orthoCompileMesh)

    this.perspCamera.position.set(0, 0.35, 3.2)
    this.perspCamera.lookAt(0, 0, 0)
    this.pbrMesh = new Mesh<BufferGeometry, NodeMaterial>(this.geometries.sphere, this.starterMaterial)
    this.pbrScene.add(this.pbrMesh)
    this.pbrScene.backgroundBlurriness = 0.46
    this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY

    this.pbrCompileCamera.position.set(0, 0.35, 3.2)
    this.pbrCompileCamera.lookAt(0, 0, 0)
    this.pbrCompileMesh = new Mesh<BufferGeometry, NodeMaterial>(this.geometries.sphere, this.starterMaterial)
    this.pbrCompileScene.add(this.pbrCompileMesh)
    this.pbrCompileScene.backgroundBlurriness = 0.46
    this.pbrCompileScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY
  }

  /** 注册设备恢复完成后的回调（用于各服务清空旧缓存并重新挂载表面），返回取消订阅函数。 */
  onRecovered(listener: () => void): () => void {
    this.recoveryListeners.add(listener)
    return () => this.recoveryListeners.delete(listener)
  }

  /** 初始化底层 WebGPU 渲染器并烘焙 HDR 环境贴图。 */
  async init(): Promise<void> {
    await this.setupRenderer()
  }

  /** 创建并校验原生 WebGPU 后端实例，加载并烘焙 HDR PMREM 环境贴图并挂载设备丢失监听。 */
  private async setupRenderer(): Promise<void> {
    const hdrPrefetch = this.environment.prefetchHdr()
    const renderer = new WebGPURenderer({ alpha: false, antialias: true })
    try {
      await renderer.init()
      if (renderer.coordinateSystem !== WebGPUCoordinateSystem) {
        throw new Error('当前环境未能启用 WebGPU 后端')
      }
    } catch (err) {
      try {
        await renderer.dispose()
      } catch {
        /* 忽略销毁半初始化渲染器时的次生异常 */
      }
      throw err
    }

    if (this.disposed) {
      await renderer.dispose()
      return
    }

    renderer.setClearColor(0x080b11, 1)
    const defaultTarget = renderer.getCanvasTarget()
    defaultTarget.setPixelRatio(1)
    defaultTarget.setSize(4, 4, false)

    const createdEpoch = ++this.epoch
    renderer.onDeviceLost = () => {
      if (this.disposed || this.epoch !== createdEpoch) return
      void this.recover()
    }
    renderer.onError = message => {
      if (this.disposed || this.epoch !== createdEpoch) return
      this.lastError.value = '图形设备报告错误：' + message
    }

    await hdrPrefetch
    if (this.disposed || this.epoch !== createdEpoch) {
      await renderer.dispose()
      return
    }

    this.renderer = renderer
    this.defaultTarget = defaultTarget

    let bakedEnv: CubeRenderTarget
    try {
      bakedEnv = await this.environment.bake(renderer)
    } catch (err) {
      if (this.epoch === createdEpoch) {
        await this.destroyCurrentRenderer()
      } else {
        try {
          await renderer.dispose()
        } catch {
          /* 忽略旧渲染器销毁异常 */
        }
      }
      throw err
    }

    if (this.disposed || this.epoch !== createdEpoch) {
      try {
        bakedEnv.dispose()
      } catch {
        /* 忽略过期环境贴图销毁异常 */
      }
      if (this.renderer === renderer) {
        await this.destroyCurrentRenderer()
      } else {
        try {
          await renderer.dispose()
        } catch {
          /* 忽略过期渲染器销毁异常 */
        }
      }
      return
    }

    const envTex = this.environment.commitBakedTarget(bakedEnv)
    this.pbrScene.background = envTex
    this.pbrCompileScene.background = envTex

    this.lastError.value = ''
    this.status.value = 'ready'
  }

  /** 递增生命周期代次、解除旧渲染器事件并释放关联资源，避免重建期间继续触发失效回调或并发竞态。 */
  private async destroyCurrentRenderer(): Promise<void> {
    this.epoch++
    this.pbrScene.background = null
    this.pbrCompileScene.background = null
    this.environment.releaseDeviceResources()

    const old = this.renderer
    this.renderer = null
    this.defaultTarget = null
    if (!old) return
    old.onDeviceLost = () => {}
    old.onError = () => {}
    this.orthoMesh.material = this.starterMaterial
    this.pbrMesh.material = this.starterMaterial
    this.orthoCompileMesh.material = this.starterMaterial
    this.pbrCompileMesh.material = this.starterMaterial
    try {
      await old.dispose()
    } catch {
      /* 设备丢失后释放旧资源可能抛错，安全忽略 */
    }
  }

  /** 设备丢失后执行最多 3 次指数退避重建，成功后通知所有订阅者恢复表面。 */
  async recover(): Promise<void> {
    if (this.disposed) return
    if (this.recoveringPromise) return this.recoveringPromise

    this.status.value = 'lost'
    this.recoveringPromise = (async () => {
      this.status.value = 'recovering'
      await this.destroyCurrentRenderer()

      while (!this.disposed && this.consecutiveFailures < 3) {
        const delay = [150, 400, 800][this.consecutiveFailures] ?? 800
        await new Promise(resolve => window.setTimeout(resolve, delay))
        if (this.disposed) return
        try {
          await this.setupRenderer()
          this.consecutiveFailures = 0
          for (const listener of this.recoveryListeners) listener()
          return
        } catch (err) {
          this.consecutiveFailures++
          this.lastError.value = String(err instanceof Error ? err.message : err)
          await this.destroyCurrentRenderer()
        }
      }

      if (!this.disposed) {
        this.status.value = 'failed'
      }
    })().finally(() => {
      this.recoveringPromise = null
    })

    return this.recoveringPromise
  }

  /** 重置连续失败计数并手动触发一次设备恢复。 */
  async retry(): Promise<void> {
    if (this.disposed || this.recoveringPromise) return
    this.consecutiveFailures = 0
    await this.recover()
  }

  /** 为外部 `<canvas>` 包装一个像素比为 1 的独立 `CanvasTarget`。 */
  attach(canvas: HTMLCanvasElement): CanvasTarget {
    const target = new CanvasTarget(canvas)
    target.setPixelRatio(1)
    return target
  }

  /** 卸载并销毁 `CanvasTarget`（若其正处于当前绑定态，先切回默认离屏目标）。 */
  detach(target: CanvasTarget): void {
    if (this.renderer && this.defaultTarget && this.renderer.getCanvasTarget() === target) {
      this.renderer.setCanvasTarget(this.defaultTarget)
    }
    target.dispose()
  }

  /** 暴露当前活动 HDR PMREM 纹理（供自定义场景复用环境背景）。 */
  get envBackgroundTexture() {
    return this.pbrScene.background
  }

  /** 设置环境贴图实时强度倍率（供自定义场景渲染期使用）。 */
  setEnvironmentIntensity(intensity: number): void {
    this.environment.intensityUniform.value = Number.isFinite(intensity) ? Math.max(0, intensity) : 1.0
  }

  /** 将指定材质渲染到目标画布：支持 2D 平面正交铺满、非受光旋转球体，以及 3D 透视轨道与 HDR 背景照明。 */
  drawSurface(
    target: CanvasTarget,
    width: number,
    height: number,
    material: NodeMaterial,
    mode: PreviewMode = 'plane',
    yaw = 0,
    options?: SurfaceDrawOptions,
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') return

    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    const usePbr3D = is3DPreviewMode(mode) && options?.pbrScene === true
    const rawEnvIntensity = options?.envIntensity ?? 1.0
    const envIntensity = Number.isFinite(rawEnvIntensity) ? Math.max(0, rawEnvIntensity) : 1.0
    const threeToneMapping = material.toneMapped
      ? toThreeToneMapping(options?.toneMapping ?? DEFAULT_TONE_MAPPING)
      : NoToneMapping
    const exposure = clampExposure(options?.exposure ?? DEFAULT_EXPOSURE)

    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(target)
    try {
      if (target.domElement.width !== w || target.domElement.height !== h) {
        target.setSize(w, h, false)
      }
      const aspect = w / h
      this.environment.intensityUniform.value = envIntensity

      if (usePbr3D) {
        const pitch = Math.max(-1.45, Math.min(1.45, options?.pitch ?? 0.22))
        const zoom = Math.max(0.45, Math.min(2.6, options?.zoom ?? 1))
        const aspectFit = aspect < 1 ? 1 / Math.max(0.55, aspect) : 1
        const radius = (3.15 / zoom) * aspectFit
        const cosPitch = Math.cos(pitch)
        this.perspCamera.aspect = aspect
        this.perspCamera.position.set(
          -radius * cosPitch * Math.sin(yaw),
          radius * Math.sin(pitch),
          radius * cosPitch * Math.cos(yaw),
        )
        this.perspCamera.lookAt(0, 0, 0)
        this.perspCamera.updateProjectionMatrix()

        this.pbrMesh.geometry = this.geometries.forMode(mode)
        this.pbrMesh.rotation.set(mode === 'cloth' ? -0.48 : 0, 0, 0)
        this.pbrMesh.material = material

        renderer.toneMapping = threeToneMapping
        renderer.toneMappingExposure = exposure
        this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * envIntensity
        renderer.render(this.pbrScene, this.perspCamera)
      } else {
        this.orthoCamera.left = -aspect
        this.orthoCamera.right = aspect
        this.orthoCamera.top = 1
        this.orthoCamera.bottom = -1
        this.orthoCamera.updateProjectionMatrix()

        const is3D = is3DPreviewMode(mode)
        this.orthoMesh.geometry = is3D ? this.geometries.forMode(mode) : this.geometries.plane
        this.orthoMesh.material = material
        if (is3D) {
          this.orthoMesh.scale.setScalar(0.86 * Math.min(aspect, 1))
          this.orthoMesh.rotation.set(options?.pitch ?? 0, yaw, 0)
        } else {
          this.orthoMesh.scale.set(aspect, 1, 1)
          this.orthoMesh.rotation.set(0, 0, 0)
        }
        renderer.toneMapping = threeToneMapping
        renderer.toneMappingExposure = exposure
        renderer.render(this.orthoScene, this.orthoCamera)
      }
    } finally {
      this.environment.intensityUniform.value = 1.0
      this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY
      this.orthoMesh.material = this.starterMaterial
      this.pbrMesh.material = this.starterMaterial
      renderer.toneMapping = NoToneMapping
      renderer.toneMappingExposure = DEFAULT_EXPOSURE
      renderer.setCanvasTarget(defaultTarget)
    }
  }

  /** 将所有涉及共享离屏编译场景与 `toneMapping` 切换的异步编译严格排队串行执行。 */
  private enqueueCompile<T>(task: () => Promise<T>): Promise<T> {
    const run = this.compileQueue.then(task, task)
    this.compileQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 在匹配的离屏编译场景上串行异步预编译材质的 WGSL 渲染管线。 */
  compileMaterial(
    material: NodeMaterial,
    pbrScene = false,
    toneMappingMode: ToneMappingMode = DEFAULT_TONE_MAPPING,
  ): Promise<void> {
    return this.enqueueCompile(async () => {
      const renderer = this.renderer
      const defaultTarget = this.defaultTarget
      if (!renderer || !defaultTarget || this.status.value !== 'ready') {
        throw new Error('渲染器尚未就绪')
      }
      renderer.setRenderTarget(null)
      renderer.setCanvasTarget(defaultTarget)
      renderer.toneMapping = material.toneMapped ? toThreeToneMapping(toneMappingMode) : NoToneMapping
      renderer.toneMappingExposure = DEFAULT_EXPOSURE

      const targetMesh = pbrScene ? this.pbrCompileMesh : this.orthoCompileMesh
      const targetScene = pbrScene ? this.pbrCompileScene : this.orthoCompileScene
      const targetCam = pbrScene ? this.pbrCompileCamera : this.orthoCompileCamera

      targetMesh.material = material
      try {
        await renderer.compileAsync(targetScene, targetCam)
      } finally {
        if (targetMesh.material === material) {
          targetMesh.material = this.starterMaterial
        }
        renderer.toneMapping = NoToneMapping
      }
    })
  }

  /** 将全屏平面材质渲染到离屏 `RenderTarget`，供导出 PNG / MRT 贴图烘焙回读使用。 */
  renderToTarget(
    material: NodeMaterial,
    renderTarget: Parameters<WebGPURenderer['setRenderTarget']>[0],
    envIntensity = 1.0,
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') {
      throw new Error('渲染器尚未就绪')
    }
    this.orthoCamera.left = -1
    this.orthoCamera.right = 1
    this.orthoCamera.top = 1
    this.orthoCamera.bottom = -1
    this.orthoCamera.updateProjectionMatrix()
    this.orthoMesh.geometry = this.geometries.plane
    this.orthoMesh.scale.set(1, 1, 1)
    this.orthoMesh.rotation.set(0, 0, 0)
    this.orthoMesh.material = material

    this.environment.intensityUniform.value = Number.isFinite(envIntensity) ? Math.max(0, envIntensity) : 1.0
    renderer.toneMapping = NoToneMapping
    renderer.setCanvasTarget(defaultTarget)
    renderer.setRenderTarget(renderTarget)
    try {
      renderer.render(this.orthoScene, this.orthoCamera)
    } finally {
      this.environment.intensityUniform.value = 1.0
      this.orthoMesh.material = this.starterMaterial
      renderer.setRenderTarget(null)
    }
  }

  /** 将 2D/3D 预览材质与 HDR 环境背景渲染到离屏 `RenderTarget`（线性空间无色调映射，供 MCP 截图后处理使用）。 */
  renderSurfaceToTarget(
    material: NodeMaterial,
    renderTarget: Parameters<WebGPURenderer['setRenderTarget']>[0],
    width: number,
    height: number,
    mode: PreviewMode = 'sphere',
    yaw = 0,
    options?: SurfaceDrawOptions,
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') {
      throw new Error('渲染器尚未就绪')
    }

    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    const aspect = w / h
    const usePbr3D = is3DPreviewMode(mode) && options?.pbrScene === true
    const rawEnvIntensity = options?.envIntensity ?? 1.0
    const envIntensity = Number.isFinite(rawEnvIntensity) ? Math.max(0, rawEnvIntensity) : 1.0

    renderer.setCanvasTarget(defaultTarget)
    renderer.setRenderTarget(renderTarget)
    renderer.toneMapping = NoToneMapping
    try {
      this.environment.intensityUniform.value = envIntensity
      if (usePbr3D) {
        const pitch = Math.max(-1.45, Math.min(1.45, options?.pitch ?? 0.22))
        const zoom = Math.max(0.45, Math.min(2.6, options?.zoom ?? 1))
        const aspectFit = aspect < 1 ? 1 / Math.max(0.55, aspect) : 1
        const radius = (3.15 / zoom) * aspectFit
        const cosPitch = Math.cos(pitch)
        this.perspCamera.aspect = aspect
        this.perspCamera.position.set(
          -radius * cosPitch * Math.sin(yaw),
          radius * Math.sin(pitch),
          radius * cosPitch * Math.cos(yaw),
        )
        this.perspCamera.lookAt(0, 0, 0)
        this.perspCamera.updateProjectionMatrix()

        this.pbrMesh.geometry = this.geometries.forMode(mode)
        this.pbrMesh.rotation.set(mode === 'cloth' ? -0.48 : 0, 0, 0)
        this.pbrMesh.material = material
        this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * envIntensity
        renderer.render(this.pbrScene, this.perspCamera)
      } else {
        this.orthoCamera.left = -aspect
        this.orthoCamera.right = aspect
        this.orthoCamera.top = 1
        this.orthoCamera.bottom = -1
        this.orthoCamera.updateProjectionMatrix()

        const is3D = is3DPreviewMode(mode)
        this.orthoMesh.geometry = is3D ? this.geometries.forMode(mode) : this.geometries.plane
        this.orthoMesh.material = material
        if (is3D) {
          this.orthoMesh.scale.setScalar(0.86 * Math.min(aspect, 1))
          this.orthoMesh.rotation.set(options?.pitch ?? 0, yaw, 0)
        } else {
          this.orthoMesh.scale.set(aspect, 1, 1)
          this.orthoMesh.rotation.set(0, 0, 0)
        }
        renderer.render(this.orthoScene, this.orthoCamera)
      }
    } finally {
      this.environment.intensityUniform.value = 1.0
      this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY
      this.orthoMesh.material = this.starterMaterial
      this.pbrMesh.material = this.starterMaterial
      renderer.setRenderTarget(null)
    }
  }

  /** 将自定义场景（如动态星河或 3D 预览场景）渲染到目标画布，绘制完成后自动切回默认离屏目标。 */
  renderCustomScene(
    target: CanvasTarget,
    width: number,
    height: number,
    scene: Scene,
    camera: Camera,
    options?: {
      toneMapping?: ToneMappingMode | undefined
      exposure?: number | undefined
      envIntensity?: number | undefined
    },
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') return

    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    const rawEnvIntensity = options?.envIntensity
    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(target)
    try {
      if (target.domElement.width !== w || target.domElement.height !== h) {
        target.setSize(w, h, false)
      }
      if (rawEnvIntensity !== undefined) {
        this.environment.intensityUniform.value = Number.isFinite(rawEnvIntensity) ? Math.max(0, rawEnvIntensity) : 1.0
      }
      renderer.toneMapping = options?.toneMapping ? toThreeToneMapping(options.toneMapping) : NoToneMapping
      renderer.toneMappingExposure = clampExposure(options?.exposure ?? DEFAULT_EXPOSURE)
      renderer.render(scene, camera)
    } finally {
      this.environment.intensityUniform.value = 1.0
      renderer.toneMapping = NoToneMapping
      renderer.toneMappingExposure = DEFAULT_EXPOSURE
      renderer.setCanvasTarget(defaultTarget)
    }
  }

  /** 将自定义场景渲染到离屏 `RenderTarget`（供场景截图导出使用）。 */
  renderCustomSceneToTarget(
    renderTarget: Parameters<WebGPURenderer['setRenderTarget']>[0],
    scene: Scene,
    camera: Camera,
    options?: {
      toneMapping?: ToneMappingMode | undefined
      exposure?: number | undefined
      envIntensity?: number | undefined
    },
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') {
      throw new Error('渲染器尚未就绪')
    }
    renderer.setCanvasTarget(defaultTarget)
    renderer.setRenderTarget(renderTarget)
    try {
      if (options?.envIntensity !== undefined) {
        this.environment.intensityUniform.value = Number.isFinite(options.envIntensity)
          ? Math.max(0, options.envIntensity)
          : 1.0
      }
      renderer.toneMapping = options?.toneMapping ? toThreeToneMapping(options.toneMapping) : NoToneMapping
      renderer.toneMappingExposure = clampExposure(options?.exposure ?? DEFAULT_EXPOSURE)
      renderer.render(scene, camera)
    } finally {
      this.environment.intensityUniform.value = 1.0
      renderer.toneMapping = NoToneMapping
      renderer.toneMappingExposure = DEFAULT_EXPOSURE
      renderer.setRenderTarget(null)
    }
  }

  /** 在默认离屏目标上串行异步预编译自定义场景的所有 WGSL 渲染管线。 */
  compileCustomScene(
    scene: Scene,
    camera: Camera,
    options?: {
      toneMapping?: ToneMappingMode | undefined
      exposure?: number | undefined
    },
  ): Promise<void> {
    return this.enqueueCompile(async () => {
      const renderer = this.renderer
      const defaultTarget = this.defaultTarget
      if (!renderer || !defaultTarget || this.status.value !== 'ready') return
      renderer.setRenderTarget(null)
      renderer.setCanvasTarget(defaultTarget)
      renderer.toneMapping = options?.toneMapping ? toThreeToneMapping(options.toneMapping) : NoToneMapping
      renderer.toneMappingExposure = clampExposure(options?.exposure ?? DEFAULT_EXPOSURE)
      try {
        await renderer.compileAsync(scene, camera)
      } finally {
        renderer.toneMapping = NoToneMapping
        renderer.toneMappingExposure = DEFAULT_EXPOSURE
      }
    })
  }

  /** 异步监听当前已提交 WebGPU 队列完成事件（供自适应分辨率评估真实 GPU 帧耗时，不可用时返回 `null`）。 */
  onQueueSubmittedWorkDone(): Promise<void> | null {
    const renderer = this.renderer
    if (!renderer || this.status.value !== 'ready') return null
    const backend = (
      renderer as unknown as {
        backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } }
      }
    ).backend
    const queue = backend?.device?.queue
    if (!queue || typeof queue.onSubmittedWorkDone !== 'function') return null
    try {
      return queue.onSubmittedWorkDone()
    } catch {
      return null
    }
  }

  /** 彻底销毁渲染器、HDR 源贴图、PMREM 环境贴图、几何体与占位材质。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.destroyCurrentRenderer()
    this.environment.dispose()
    this.starterMaterial.dispose()
    this.geometries.dispose()
  }
}
