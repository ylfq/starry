/**
 * 全局唯一的 WebGPU 渲染器与设备上下文。
 * 管理多画布 `CanvasTarget` 挂载与绘制、离屏材质预编译、导出离屏渲染目标以及设备丢失后的自动退避恢复。
 */

import { ref, type Ref } from 'vue'
import {
  CanvasTarget,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  SphereGeometry,
  WebGPUCoordinateSystem,
  WebGPURenderer,
} from 'three/webgpu'

/** 材质预览几何体模式：二维平面或三维光照球体。 */
export type PreviewMode = 'plane' | 'sphere'
/** WebGPU 设备运行状态机。 */
export type GPUStatus = 'initializing' | 'ready' | 'lost' | 'recovering' | 'failed'

/** 单例 WebGPU 渲染上下文管理器。 */
export class GPUContext {
  readonly status: Ref<GPUStatus> = ref('initializing')
  readonly lastError: Ref<string> = ref('')
  /** 设备生命周期代次；每次重建渲染器递增，用于丢弃过期异步编译/回读任务。 */
  epoch = 0

  renderer: WebGPURenderer | null = null
  private defaultTarget: CanvasTarget | null = null
  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly planeGeometry = new PlaneGeometry(2, 2)
  private readonly sphereGeometry = new SphereGeometry(1, 96, 64)
  private readonly starterMaterial = new MeshBasicNodeMaterial()
  private readonly mesh: Mesh<PlaneGeometry | SphereGeometry, MeshBasicNodeMaterial>

  private readonly compileScene = new Scene()
  private readonly compileCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly compileMesh: Mesh<PlaneGeometry, MeshBasicNodeMaterial>

  private readonly recoveryListeners = new Set<() => void>()
  private consecutiveFailures = 0
  private recoveringPromise: Promise<void> | null = null
  private disposed = false

  constructor() {
    this.camera.position.z = 3
    this.compileCamera.position.z = 3
    this.mesh = new Mesh<PlaneGeometry | SphereGeometry, MeshBasicNodeMaterial>(this.planeGeometry, this.starterMaterial)
    this.scene.add(this.mesh)
    this.compileMesh = new Mesh(this.planeGeometry, this.starterMaterial)
    this.compileScene.add(this.compileMesh)
  }

  /** 注册设备恢复完成后的回调（用于各服务清空旧缓存并重新挂载表面），返回取消订阅函数。 */
  onRecovered(listener: () => void): () => void {
    this.recoveryListeners.add(listener)
    return () => this.recoveryListeners.delete(listener)
  }

  /** 初始化底层 WebGPU 渲染器。 */
  async init(): Promise<void> {
    await this.setupRenderer()
  }

  /** 创建并校验原生 WebGPU 后端实例，挂载设备丢失与错误监听。 */
  private async setupRenderer(): Promise<void> {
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

    renderer.setClearColor(0x151716, 1)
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

    this.renderer = renderer
    this.defaultTarget = defaultTarget
    this.lastError.value = ''
    this.status.value = 'ready'
  }

  /** 解除旧渲染器事件并释放关联资源，避免重建期间继续触发失效回调。 */
  private async destroyCurrentRenderer(): Promise<void> {
    const old = this.renderer
    this.renderer = null
    this.defaultTarget = null
    if (!old) return
    old.onDeviceLost = () => {}
    old.onError = () => {}
    this.mesh.material = this.starterMaterial
    this.compileMesh.material = this.starterMaterial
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

  /** 将指定材质渲染到目标画布，支持自适应纵横比的平面铺满或可旋转 3D 球体展示。 */
  drawSurface(
    target: CanvasTarget,
    width: number,
    height: number,
    material: MeshBasicNodeMaterial,
    mode: PreviewMode = 'plane',
    yaw = 0,
  ): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') return

    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))

    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(target)
    try {
      // 必须在成为当前 CanvasTarget 后再调整尺寸，使后端同步失效旧帧缓冲附件
      if (target.domElement.width !== w || target.domElement.height !== h) {
        target.setSize(w, h, false)
      }
      const aspect = w / h
      this.camera.left = -aspect
      this.camera.right = aspect
      this.camera.top = 1
      this.camera.bottom = -1
      this.camera.updateProjectionMatrix()

      const globe = mode === 'sphere'
      this.mesh.geometry = globe ? this.sphereGeometry : this.planeGeometry
      this.mesh.material = material
      if (globe) this.mesh.scale.setScalar(0.86 * Math.min(aspect, 1))
      else this.mesh.scale.set(aspect, 1, 1)
      this.mesh.rotation.y = globe ? yaw : 0
      renderer.render(this.scene, this.camera)
    } finally {
      this.mesh.material = this.starterMaterial
      renderer.setCanvasTarget(defaultTarget)
    }
  }

  /** 在专用离屏编译场景上异步预编译材质的 WGSL 渲染管线，避免首帧卡顿。 */
  async compileMaterial(material: MeshBasicNodeMaterial): Promise<void> {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') {
      throw new Error('渲染器尚未就绪')
    }
    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(defaultTarget)
    this.compileMesh.material = material
    try {
      await renderer.compileAsync(this.compileScene, this.compileCamera)
    } finally {
      if (this.compileMesh.material === material) {
        this.compileMesh.material = this.starterMaterial
      }
    }
  }

  /** 将全屏平面材质渲染到离屏 `RenderTarget`，供导出 PNG 像素回读使用。 */
  renderToTarget(material: MeshBasicNodeMaterial, renderTarget: Parameters<WebGPURenderer['setRenderTarget']>[0]): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') {
      throw new Error('渲染器尚未就绪')
    }
    this.camera.left = -1
    this.camera.right = 1
    this.camera.top = 1
    this.camera.bottom = -1
    this.camera.updateProjectionMatrix()
    this.mesh.geometry = this.planeGeometry
    this.mesh.scale.set(1, 1, 1)
    this.mesh.rotation.y = 0
    this.mesh.material = material

    renderer.setCanvasTarget(defaultTarget)
    renderer.setRenderTarget(renderTarget)
    try {
      renderer.render(this.scene, this.camera)
    } finally {
      this.mesh.material = this.starterMaterial
      renderer.setRenderTarget(null)
    }
  }

  /** 彻底销毁渲染器、几何体与占位材质。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.destroyCurrentRenderer()
    this.starterMaterial.dispose()
    this.planeGeometry.dispose()
    this.sphereGeometry.dispose()
  }
}
