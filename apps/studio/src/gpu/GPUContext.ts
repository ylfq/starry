/**
 * 全局唯一的 WebGPU 渲染器与双场景（2D 正交 + 3D PBR 透视）设备上下文。
 * 管理多画布 `CanvasTarget` 挂载与绘制、真实 HDR 环境贴图（`royal_esplanade_1k.hdr`）PMREM 预积分烘焙、
 * 包含硬边多面体水晶在内的五种三维切线几何体、离屏材质预编译、导出渲染目标以及设备丢失后的自动退避恢复。
 */

import { ref, type Ref } from 'vue'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { pmremTexture, uniform } from 'three/tsl'
import {
  BackSide,
  BoxGeometry,
  BufferGeometry,
  CanvasTarget,
  Color,
  CubeTexture,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  NeutralToneMapping,
  NodeMaterial,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  Texture,
  TorusKnotGeometry,
  Uint16BufferAttribute,
  Vector3,
  WebGPUCoordinateSystem,
  WebGPURenderer,
  type Camera,
  type CubeRenderTarget,
  type Node,
  type UniformNode,
} from 'three/webgpu'

/** 材质预览几何体模式：二维平面或五种三维网格模型（球体、硬边水晶多面体、圆角方块、环结、曲面）。 */
export type PreviewMode = 'plane' | 'sphere' | 'crystal' | 'box' | 'torus' | 'cloth'

/** 判断预览模式是否为三维几何体视窗。 */
export function is3DPreviewMode(mode: PreviewMode): boolean {
  return mode !== 'plane'
}

/** MRT 多渲染目标视窗检视模式（单目标切换或 2×2 四宫格同屏对比）。 */
export type PreviewChannel = 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'quad'

/** MRT 多渲染目标检视模式展示清单。 */
export const PREVIEW_CHANNELS: readonly { readonly id: PreviewChannel; readonly label: string }[] = [
  { id: 'target0', label: 'Target 0 · 主渲染' },
  { id: 'mrt1', label: 'MRT 1 · 附件 1' },
  { id: 'mrt2', label: 'MRT 2 · 附件 2' },
  { id: 'mrt3', label: 'MRT 3 · 附件 3' },
  { id: 'quad', label: 'MRT 2×2 四宫格' },
] as const

/** 三维轨道相机与环境绘制参数。 */
export interface SurfaceDrawOptions {
  pitch?: number
  zoom?: number
  exposure?: number
  /** 场景环境贴图强度倍率（默认 1.0，同时作用于 PMREM IBL 采样与 3D 视窗 HDR 背景亮度）。 */
  envIntensity?: number
  /** 为真时启用 3D PBR 透视场景与 HDR IBL 环境贴图；否则沿用经典正交场景（`output`）。 */
  pbrScene?: boolean
}

/** WebGPU 设备运行状态机。 */
export type GPUStatus = 'initializing' | 'ready' | 'lost' | 'recovering' | 'failed'

const STUDIO_HDR_URL = `${import.meta.env.BASE_URL}env/royal_esplanade_1k.hdr`
const BASE_ENV_BACKGROUND_INTENSITY = 0.26

/** 构造带平滑圆角法线与保留索引 UV 拓扑的倒角立方体几何体，保证 `computeTangents()` 成功执行。 */
function createIndexedRoundedBox(size: number, radius: number, segments: number): BufferGeometry {
  const geo = new BoxGeometry(size, size, size, segments, segments, segments)
  const pos = geo.getAttribute('position')
  const nrm = geo.getAttribute('normal')
  const half = size * 0.5
  const inner = Math.max(0.001, half - radius)
  const p = new Vector3()
  const clamped = new Vector3()
  const dir = new Vector3()

  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i)
    clamped.set(
      Math.max(-inner, Math.min(inner, p.x)),
      Math.max(-inner, Math.min(inner, p.y)),
      Math.max(-inner, Math.min(inner, p.z)),
    )
    dir.subVectors(p, clamped)
    if (dir.lengthSq() > 1e-8) {
      dir.normalize()
    } else {
      dir.fromBufferAttribute(nrm, i).normalize()
    }
    nrm.setXYZ(i, dir.x, dir.y, dir.z)
    pos.setXYZ(i, clamped.x + dir.x * radius, clamped.y + dir.y * radius, clamped.z + dir.z * radius)
  }
  pos.needsUpdate = true
  nrm.needsUpdate = true
  return geo
}

/**
 * 构造硬边双尖六方多切面水晶多面体（Doubly-Terminated Faceted Crystal Polyhedron）：
 * - 包含顶锥 6 切面、上肩棱 12 斜切面、主六方柱 6 严格共面镜面切面、下腰棱 12 斜切面与底锥 6 切面（共 42 个独立硬边平面）；
 * - 按独立切面拆分顶点并写入精确解析平面法线与等距切平面 UV，同时保留索引缓冲区使 `computeTangents()` 生成精确切线帧，
 *   确保清漆高光、HDR 镜面反射、三波长折射色散与法线贴图在每块平整晶面上呈现凌厉棱线与切面闪耀。
 */
function createHardEdgedCrystalGeometry(): BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const worldUp = new Vector3(0, 1, 0)
  const edgeA = new Vector3()
  const edgeB = new Vector3()
  const faceNormal = new Vector3()
  const centroid = new Vector3()
  const uAxis = new Vector3()
  const vAxis = new Vector3()

  /** 向缓冲区发射一个严格共面的凸多边形晶面（3 或 4 顶点），自动校验外法线朝向并投影等距平面 UV。 */
  const emitFlatFacet = (verts: readonly Vector3[]): void => {
    centroid.set(0, 0, 0)
    for (const v of verts) centroid.add(v)
    centroid.multiplyScalar(1 / verts.length)

    edgeA.subVectors(verts[1]!, verts[0]!)
    edgeB.subVectors(verts[2]!, verts[0]!)
    faceNormal.crossVectors(edgeA, edgeB).normalize()

    const ordered = faceNormal.dot(centroid) < 0 ? [...verts].reverse() : verts
    if (ordered !== verts) {
      faceNormal.negate()
    }

    if (Math.abs(faceNormal.y) > 0.999) {
      uAxis.set(1, 0, 0)
    } else {
      uAxis.crossVectors(worldUp, faceNormal).normalize()
    }
    vAxis.crossVectors(faceNormal, uAxis).normalize()

    const baseIdx = positions.length / 3
    for (const p of ordered) {
      positions.push(p.x, p.y, p.z)
      normals.push(faceNormal.x, faceNormal.y, faceNormal.z)
      uvs.push(p.dot(uAxis) * 0.46 + 0.5, p.dot(vAxis) * 0.46 + 0.5)
    }

    for (let i = 1; i < ordered.length - 1; i++) {
      indices.push(baseIdx, baseIdx + i, baseIdx + i + 1)
    }
  }

  const sides = 6
  const step = (Math.PI * 2) / sides
  const halfStep = step * 0.5
  // 天然六方刚玉/石英三方对称习性：交替主/副晶面微半径差，旋转时产生富有韵律的切面高光闪烁
  const radialHabit = [1.04, 0.95, 1.04, 0.95, 1.04, 0.95] as const

  const ringPoint = (y: number, radius: number, angle: number): Vector3 =>
    new Vector3(radius * Math.sin(angle), y, radius * Math.cos(angle))

  const topApex = new Vector3(0, 1.08, 0)
  const botApex = new Vector3(0, -1.06, 0)

  const crownRing: Vector3[] = []
  const upperGirdle: Vector3[] = []
  const lowerGirdle: Vector3[] = []
  const pavilionRing: Vector3[] = []

  for (let i = 0; i < sides; i++) {
    const h = radialHabit[i]!
    const crownAngle = i * step + halfStep
    const girdleAngle = i * step
    crownRing.push(ringPoint(0.7, 0.41, crownAngle))
    upperGirdle.push(ringPoint(0.41, 0.66 * h, girdleAngle))
    lowerGirdle.push(ringPoint(-0.39, 0.62 * h, girdleAngle))
    pavilionRing.push(ringPoint(-0.69, 0.39, crownAngle))
  }

  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides
    const prev = (i + sides - 1) % sides

    // 1. 顶锥主尖晶面（6 面）
    emitFlatFacet([topApex, crownRing[i]!, crownRing[next]!])

    // 2. 上肩棱交错斜切面（12 面：6 枚上三角 + 6 枚下斜三角）
    emitFlatFacet([crownRing[i]!, upperGirdle[i]!, upperGirdle[next]!])
    emitFlatFacet([crownRing[prev]!, upperGirdle[i]!, crownRing[i]!])

    // 3. 六方柱身主镜面（6 面：上下腰棱同相位成比例缩放，四顶点严格共面无折痕）
    emitFlatFacet([upperGirdle[i]!, lowerGirdle[i]!, lowerGirdle[next]!, upperGirdle[next]!])

    // 4. 下腰棱交错斜切面（12 面）
    emitFlatFacet([lowerGirdle[i]!, pavilionRing[i]!, lowerGirdle[next]!])
    emitFlatFacet([lowerGirdle[i]!, pavilionRing[prev]!, pavilionRing[i]!])

    // 5. 底锥收尖晶面（6 面）
    emitFlatFacet([pavilionRing[next]!, pavilionRing[i]!, botApex])
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geo.setIndex(new Uint16BufferAttribute(indices, 1))
  return geo
}

/** 当离线测试环境无法通过 HTTP 加载静态 `.hdr` 贴图时的轻量兜底环境场景。 */
function buildFallbackEnvScene(): { scene: Scene; dispose: () => void } {
  const scene = new Scene()
  const disposables: { dispose: () => void }[] = []

  const addPanel = (
    color: [number, number, number],
    pos: [number, number, number],
    scale: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    backSide = false,
  ) => {
    const geo = new BoxGeometry(1, 1, 1)
    const mat = new MeshBasicNodeMaterial()
    mat.color = new Color(color[0], color[1], color[2])
    mat.toneMapped = false
    if (backSide) mat.side = BackSide
    const mesh = new Mesh(geo, mat)
    mesh.position.set(pos[0], pos[1], pos[2])
    mesh.scale.set(scale[0], scale[1], scale[2])
    mesh.rotation.set(rot[0], rot[1], rot[2])
    scene.add(mesh)
    disposables.push(geo, mat)
  }

  addPanel([0.075, 0.082, 0.084], [0, 0, 0], [32, 32, 32], [0, 0, 0], true)
  addPanel([5.4, 5.3, 5.1], [-6.5, 5.5, 6.5], [7.5, 6.5, 0.2], [0.28, -0.55, 0])
  addPanel([2.8, 3.2, 3.6], [7.5, 3.2, 4.0], [6.5, 6.5, 0.2], [0.1, 0.75, 0])
  addPanel([4.2, 4.4, 4.6], [0, 10, -2], [11, 0.2, 8])
  addPanel([0.26, 0.28, 0.28], [0, -9, 0], [18, 0.2, 18])

  return {
    scene,
    dispose: () => {
      for (const item of disposables) item.dispose()
    },
  }
}

/** 单例 WebGPU 渲染上下文管理器。 */
export class GPUContext {
  readonly status: Ref<GPUStatus> = ref('initializing')
  readonly lastError: Ref<string> = ref('')
  /** 设备生命周期代次；每次重建渲染器递增，用于丢弃过期异步编译/回读任务。 */
  epoch = 0

  renderer: WebGPURenderer | null = null
  private defaultTarget: CanvasTarget | null = null

  // 1. 2D 正交与经典 Unlit 球体预览场景
  private readonly orthoScene = new Scene()
  private readonly orthoCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly starterMaterial = new MeshBasicNodeMaterial()
  private readonly orthoMesh: Mesh<BufferGeometry, NodeMaterial>

  // 2. 3D PBR 透视与 HDR IBL 照明预览场景
  private readonly pbrScene = new Scene()
  private readonly perspCamera = new PerspectiveCamera(38, 1, 0.1, 40)
  private readonly pbrMesh: Mesh<BufferGeometry, NodeMaterial>
  private readonly keyLight = new DirectionalLight(0xfffaf2, 2.1)
  private readonly rimLight = new DirectionalLight(0xcbe2ff, 0.85)

  // 3. 2D 与 3D 离屏异步预编译场景（保持与实际绘制场景完全一致的灯光/环境/几何体属性签名）
  private readonly orthoCompileScene = new Scene()
  private readonly orthoCompileCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  private readonly orthoCompileMesh: Mesh<BufferGeometry, NodeMaterial>

  private readonly pbrCompileScene = new Scene()
  private readonly pbrCompileCamera = new PerspectiveCamera(38, 1, 0.1, 40)
  private readonly pbrCompileMesh: Mesh<BufferGeometry, NodeMaterial>
  private readonly compileKeyLight = new DirectionalLight(0xfffaf2, 2.1)
  private readonly compileRimLight = new DirectionalLight(0xcbe2ff, 0.85)

  // 共享切线预计算几何体库（均衡分段避免小尺寸视窗下产生大量亚像素微三角形与 3x 顶点置换法线冗余求值）
  private readonly planeGeometry = new PlaneGeometry(2, 2)
  private readonly sphereGeometry = new SphereGeometry(1, 64, 48)
  private readonly crystalGeometry = createHardEdgedCrystalGeometry()
  private readonly boxGeometry = createIndexedRoundedBox(1.32, 0.14, 14)
  private readonly torusGeometry = new TorusKnotGeometry(0.62, 0.21, 128, 28)
  private readonly clothGeometry = new PlaneGeometry(1.78, 1.78, 72, 72)

  private pmremGenerator: PMREMGenerator | null = null
  private envTarget: CubeRenderTarget | null = null
  private cachedHdrEquirect: DataTexture | null = null
  private hdrLoadPromise: Promise<DataTexture | null> | null = null
  private activeEnvTexture: Texture = new CubeTexture()
  private readonly envIntensityUniform: UniformNode<'float', number> = uniform(1)
  /** 串行化共享离屏编译场景上的 `compileAsync`，杜绝并发修改共享 mesh 材质与 `toneMapping` 的竞态。 */
  private compileQueue: Promise<void> = Promise.resolve()
  private readonly trackedPmremNodes = new Set<WeakRef<{ value: Texture }>>()
  private nextPmremPruneThreshold = 64

  private readonly recoveryListeners = new Set<() => void>()
  private consecutiveFailures = 0
  private recoveringPromise: Promise<void> | null = null
  private disposed = false

  constructor() {
    // 全部几何体预先生成顶点 MikkTSpace 切线，确保法线贴图、各向异性与视差节点在平滑曲面与硬边晶面上均准确一致
    for (const geo of [
      this.planeGeometry,
      this.sphereGeometry,
      this.crystalGeometry,
      this.boxGeometry,
      this.torusGeometry,
      this.clothGeometry,
    ]) {
      geo.computeTangents()
      const uv0 = geo.getAttribute('uv')
      if (uv0) {
        for (const alias of ['uv1', 'uv2', 'uv3'] as const) {
          if (!geo.getAttribute(alias)) geo.setAttribute(alias, uv0)
        }
      }
    }

    this.orthoCamera.position.z = 3
    this.orthoCompileCamera.position.z = 3
    this.orthoMesh = new Mesh<BufferGeometry, NodeMaterial>(this.planeGeometry, this.starterMaterial)
    this.orthoScene.add(this.orthoMesh)

    this.orthoCompileMesh = new Mesh<BufferGeometry, NodeMaterial>(this.planeGeometry, this.starterMaterial)
    this.orthoCompileScene.add(this.orthoCompileMesh)

    this.perspCamera.position.set(0, 0.35, 3.2)
    this.perspCamera.lookAt(0, 0, 0)
    this.keyLight.position.set(-3.4, 4.4, 4.2)
    this.rimLight.position.set(3.8, 2.2, -3.6)
    this.pbrMesh = new Mesh<BufferGeometry, NodeMaterial>(this.sphereGeometry, this.starterMaterial)
    this.pbrScene.add(this.pbrMesh, this.keyLight, this.rimLight)
    this.pbrScene.backgroundBlurriness = 0.46
    this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY

    this.pbrCompileCamera.position.set(0, 0.35, 3.2)
    this.pbrCompileCamera.lookAt(0, 0, 0)
    this.compileKeyLight.position.copy(this.keyLight.position)
    this.compileRimLight.position.copy(this.rimLight.position)
    this.pbrCompileMesh = new Mesh<BufferGeometry, NodeMaterial>(this.sphereGeometry, this.starterMaterial)
    this.pbrCompileScene.add(this.pbrCompileMesh, this.compileKeyLight, this.compileRimLight)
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

  /** 加载并内存缓存内置 1K RGBE HDR 全景图（设备恢复时直接复用内存像素重新烘焙 PMREM，免重复网络请求）。 */
  private loadHdrEquirectTexture(): Promise<DataTexture | null> {
    if (this.cachedHdrEquirect) {
      this.cachedHdrEquirect.needsUpdate = true
      return Promise.resolve(this.cachedHdrEquirect)
    }
    if (this.hdrLoadPromise) return this.hdrLoadPromise

    const loader = new HDRLoader()
    this.hdrLoadPromise = loader
      .loadAsync(STUDIO_HDR_URL)
      .then(tex => {
        if (this.disposed) {
          tex.dispose()
          return null
        }
        tex.mapping = EquirectangularReflectionMapping
        tex.needsUpdate = true
        this.cachedHdrEquirect = tex
        return tex
      })
      .catch(() => null)
      .finally(() => {
        this.hdrLoadPromise = null
      })

    return this.hdrLoadPromise
  }

  /** 构建并缓存内置 HDR 环境贴图的 PMREM 预积分辐射立方体贴图（加载失败时优雅回退程序化环境）。 */
  private async bakeHdrEnvironment(renderer: WebGPURenderer): Promise<CubeRenderTarget> {
    if (!this.pmremGenerator) {
      this.pmremGenerator = new PMREMGenerator(renderer)
    }
    const hdrEquirect = await this.loadHdrEquirectTexture()
    if (hdrEquirect) {
      return this.pmremGenerator.fromEquirectangular(hdrEquirect)
    }
    const { scene, dispose } = buildFallbackEnvScene()
    try {
      return this.pmremGenerator.fromScene(scene, 0.035)
    } finally {
      dispose()
    }
  }

  /** 创建绑定到当前活动 HDR PMREM 纹理并乘以全局环境贴图强度 Uniform 的 TSL 采样节点（弱引用追踪，材质淘汰销毁后可被 GC 自由回收）。 */
  samplePmrem = (worldDir: Node<'vec3'>, roughness: Node<'float'>): Node<'vec3'> => {
    const node = pmremTexture(this.activeEnvTexture, worldDir, roughness)
    this.trackedPmremNodes.add(new WeakRef(node as unknown as { value: Texture }))
    if (this.trackedPmremNodes.size >= this.nextPmremPruneThreshold) {
      this.pruneDeadPmremNodes()
    }
    return (node as unknown as Node<'vec3'>).mul(this.envIntensityUniform)
  }

  private pruneDeadPmremNodes(): void {
    for (const ref of this.trackedPmremNodes) {
      if (!ref.deref()) {
        this.trackedPmremNodes.delete(ref)
      }
    }
    this.nextPmremPruneThreshold = Math.max(64, this.trackedPmremNodes.size * 2)
  }

  private syncActiveEnvTexture(texture: Texture): void {
    if (this.activeEnvTexture === texture) return
    this.activeEnvTexture = texture
    for (const ref of this.trackedPmremNodes) {
      const node = ref.deref()
      if (node) {
        node.value = texture
      } else {
        this.trackedPmremNodes.delete(ref)
      }
    }
    this.nextPmremPruneThreshold = Math.max(64, this.trackedPmremNodes.size * 2)
  }

  private applyEnvTexture(texture: Texture): void {
    this.syncActiveEnvTexture(texture)
    this.pbrScene.environment = texture
    this.pbrScene.background = texture
    this.pbrCompileScene.environment = texture
    this.pbrCompileScene.background = texture
  }

  private disposeEnvMaps(): void {
    this.trackedPmremNodes.clear()
    this.nextPmremPruneThreshold = 64
    this.activeEnvTexture = new CubeTexture()
    this.pbrScene.environment = null
    this.pbrScene.background = null
    this.pbrCompileScene.environment = null
    this.pbrCompileScene.background = null
    if (this.envTarget) {
      try {
        this.envTarget.dispose()
      } catch {
        /* 忽略旧设备纹理销毁异常 */
      }
      this.envTarget = null
    }
    if (this.pmremGenerator) {
      try {
        this.pmremGenerator.dispose()
      } catch {
        /* 忽略旧设备 PMREM 销毁异常 */
      }
      this.pmremGenerator = null
    }
  }

  /** 创建并校验原生 WebGPU 后端实例，加载并烘焙 HDR PMREM 环境贴图并挂载设备丢失监听。 */
  private async setupRenderer(): Promise<void> {
    // 并行发起 HDR 文件读取与 WebGPU 设备初始化，缩短首帧启动延迟
    const hdrPrefetch = this.loadHdrEquirectTexture()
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
      bakedEnv = await this.bakeHdrEnvironment(renderer)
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
    this.envTarget = bakedEnv
    this.applyEnvTexture(this.envTarget.texture)

    this.lastError.value = ''
    this.status.value = 'ready'
  }

  /** 递增生命周期代次、解除旧渲染器事件并释放关联资源，避免重建期间继续触发失效回调或并发竞态。 */
  private async destroyCurrentRenderer(): Promise<void> {
    this.epoch++
    this.disposeEnvMaps()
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

  private geometryForMode(mode: PreviewMode): BufferGeometry {
    switch (mode) {
      case 'crystal':
        return this.crystalGeometry
      case 'box':
        return this.boxGeometry
      case 'torus':
        return this.torusGeometry
      case 'cloth':
        return this.clothGeometry
      case 'sphere':
        return this.sphereGeometry
      default:
        return this.planeGeometry
    }
  }

  /** 将指定材质渲染到目标画布：支持 2D 平面正交铺满、经典 Unlit 旋转球体，以及完整 3D PBR 透视轨道与 HDR IBL 照明。 */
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
    const usePbr3D = is3DPreviewMode(mode) && (options?.pbrScene === true || material.lights === true)
    const rawEnvIntensity = options?.envIntensity ?? 1.0
    const envIntensity = Number.isFinite(rawEnvIntensity) ? Math.max(0, rawEnvIntensity) : 1.0

    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(target)
    try {
      if (target.domElement.width !== w || target.domElement.height !== h) {
        target.setSize(w, h, false)
      }
      const aspect = w / h
      this.envIntensityUniform.value = envIntensity

      if (usePbr3D) {
        const pitch = Math.max(-1.45, Math.min(1.45, options?.pitch ?? 0.22))
        const zoom = Math.max(0.45, Math.min(2.6, options?.zoom ?? 1))
        // 竖屏/窄比例视窗下按水平视场自动拉远相机，保证球体与多面体完整居中不被左右裁切
        const aspectFit = aspect < 1 ? 1 / Math.max(0.55, aspect) : 1
        const radius = (3.15 / zoom) * aspectFit
        const cosPitch = Math.cos(pitch)
        // 相机绕世界原点轨道环绕，使模型的 positionWorld 与 normalWorld 保持真实世界方向与 HDR 环境反射对应
        this.perspCamera.aspect = aspect
        this.perspCamera.position.set(
          -radius * cosPitch * Math.sin(yaw),
          radius * Math.sin(pitch),
          radius * cosPitch * Math.cos(yaw),
        )
        this.perspCamera.lookAt(0, 0, 0)
        this.perspCamera.updateProjectionMatrix()

        this.pbrMesh.geometry = this.geometryForMode(mode)
        this.pbrMesh.rotation.set(mode === 'cloth' ? -0.48 : 0, 0, 0)
        this.pbrMesh.material = material

        const exposure = options?.exposure ?? 1.0
        renderer.toneMapping = material.toneMapped ? NeutralToneMapping : NoToneMapping
        renderer.toneMappingExposure = exposure
        this.pbrScene.environmentIntensity = envIntensity
        this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY * envIntensity
        renderer.render(this.pbrScene, this.perspCamera)
      } else {
        this.orthoCamera.left = -aspect
        this.orthoCamera.right = aspect
        this.orthoCamera.top = 1
        this.orthoCamera.bottom = -1
        this.orthoCamera.updateProjectionMatrix()

        const is3D = is3DPreviewMode(mode)
        this.orthoMesh.geometry = is3D ? this.geometryForMode(mode) : this.planeGeometry
        this.orthoMesh.material = material
        if (is3D) {
          this.orthoMesh.scale.setScalar(0.86 * Math.min(aspect, 1))
          this.orthoMesh.rotation.set(options?.pitch ?? 0, yaw, 0)
        } else {
          this.orthoMesh.scale.set(aspect, 1, 1)
          this.orthoMesh.rotation.set(0, 0, 0)
        }
        renderer.toneMapping = material.toneMapped ? NeutralToneMapping : NoToneMapping
        renderer.toneMappingExposure = options?.exposure ?? 1.0
        renderer.render(this.orthoScene, this.orthoCamera)
      }
    } finally {
      this.envIntensityUniform.value = 1.0
      this.pbrScene.environmentIntensity = 1.0
      this.pbrScene.backgroundIntensity = BASE_ENV_BACKGROUND_INTENSITY
      this.orthoMesh.material = this.starterMaterial
      this.pbrMesh.material = this.starterMaterial
      renderer.toneMapping = NoToneMapping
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

  /** 在匹配的离屏编译场景上串行异步预编译材质的 WGSL 渲染管线，避免首帧同步卡顿与共享编译网格竞态。 */
  compileMaterial(material: NodeMaterial, pbrScene = false): Promise<void> {
    return this.enqueueCompile(async () => {
      const renderer = this.renderer
      const defaultTarget = this.defaultTarget
      if (!renderer || !defaultTarget || this.status.value !== 'ready') {
        throw new Error('渲染器尚未就绪')
      }
      renderer.setRenderTarget(null)
      renderer.setCanvasTarget(defaultTarget)

      const usePbrScene = pbrScene || material.lights === true
      if (usePbrScene) {
        renderer.toneMapping = material.toneMapped ? NeutralToneMapping : NoToneMapping
        this.pbrCompileMesh.material = material
        try {
          await renderer.compileAsync(this.pbrCompileScene, this.pbrCompileCamera)
        } finally {
          if (this.pbrCompileMesh.material === material) {
            this.pbrCompileMesh.material = this.starterMaterial
          }
          renderer.toneMapping = NoToneMapping
        }
      } else {
        renderer.toneMapping = material.toneMapped ? NeutralToneMapping : NoToneMapping
        this.orthoCompileMesh.material = material
        try {
          await renderer.compileAsync(this.orthoCompileScene, this.orthoCompileCamera)
        } finally {
          if (this.orthoCompileMesh.material === material) {
            this.orthoCompileMesh.material = this.starterMaterial
          }
          renderer.toneMapping = NoToneMapping
        }
      }
    })
  }

  /** 将全屏平面材质渲染到离屏 `RenderTarget`，供导出 PNG / PBR 贴图烘焙回读使用。 */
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
    this.orthoMesh.geometry = this.planeGeometry
    this.orthoMesh.scale.set(1, 1, 1)
    this.orthoMesh.rotation.set(0, 0, 0)
    this.orthoMesh.material = material

    this.envIntensityUniform.value = Number.isFinite(envIntensity) ? Math.max(0, envIntensity) : 1.0
    renderer.toneMapping = NoToneMapping
    renderer.setCanvasTarget(defaultTarget)
    renderer.setRenderTarget(renderTarget)
    try {
      renderer.render(this.orthoScene, this.orthoCamera)
    } finally {
      this.envIntensityUniform.value = 1.0
      this.orthoMesh.material = this.starterMaterial
      renderer.setRenderTarget(null)
    }
  }

  /** 将自定义场景（如 WebGPU 动态星河多实例光学场景）渲染到目标画布，绘制完成后自动切回默认离屏目标。 */
  renderCustomScene(target: CanvasTarget, width: number, height: number, scene: Scene, camera: Camera): void {
    const renderer = this.renderer
    const defaultTarget = this.defaultTarget
    if (!renderer || !defaultTarget || this.status.value !== 'ready') return

    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    renderer.setRenderTarget(null)
    renderer.setCanvasTarget(target)
    try {
      if (target.domElement.width !== w || target.domElement.height !== h) {
        target.setSize(w, h, false)
      }
      renderer.toneMapping = NoToneMapping
      renderer.render(scene, camera)
    } finally {
      renderer.setCanvasTarget(defaultTarget)
    }
  }

  /** 在默认离屏目标上串行异步预编译自定义场景的所有 WGSL 渲染管线，避免首次进入时阻塞主线程或与材质编译竞态。 */
  compileCustomScene(scene: Scene, camera: Camera): Promise<void> {
    return this.enqueueCompile(async () => {
      const renderer = this.renderer
      const defaultTarget = this.defaultTarget
      if (!renderer || !defaultTarget || this.status.value !== 'ready') return
      renderer.setRenderTarget(null)
      renderer.setCanvasTarget(defaultTarget)
      renderer.toneMapping = NoToneMapping
      await renderer.compileAsync(scene, camera)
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
    this.cachedHdrEquirect?.dispose()
    this.cachedHdrEquirect = null
    this.starterMaterial.dispose()
    this.planeGeometry.dispose()
    this.sphereGeometry.dispose()
    this.crystalGeometry.dispose()
    this.boxGeometry.dispose()
    this.torusGeometry.dispose()
    this.clothGeometry.dispose()
  }
}
