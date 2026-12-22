/**
 * 工作室 HDR 环境贴图加载、PMREM 预积分烘焙与动态强度采样控制器。
 * 内存缓存原始 RGBE `.hdr` 纹理，设备丢失恢复时免重复网络请求重新烘焙；通过 `WeakRef` 追踪所有活跃 `pmremTexture` 节点并原地无缝切换纹理引用。
 */

import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { pmremTexture, uniform } from 'three/tsl'
import {
  BackSide,
  BoxGeometry,
  Color,
  CubeTexture,
  DataTexture,
  EquirectangularReflectionMapping,
  Mesh,
  MeshBasicNodeMaterial,
  PMREMGenerator,
  Scene,
  Texture,
  type CubeRenderTarget,
  type Node,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu'

const STUDIO_HDR_URL = `${import.meta.env.BASE_URL}env/royal_esplanade_1k.hdr`
/** 3D 预览场景背景环境贴图的基础亮度缩放系数（与用户可调的 IBL 强度相乘）。 */
export const BASE_ENV_BACKGROUND_INTENSITY = 0.26

/** 当离线环境无法加载静态 `.hdr` 贴图时的轻量程序化棚拍兜底环境场景。 */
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

/** 工作室 HDR PMREM 环境与 IBL 采样器状态管理器。 */
export class StudioEnvironment {
  readonly intensityUniform: UniformNode<'float', number> = uniform(1)

  private pmremGenerator: PMREMGenerator | null = null
  private envTarget: CubeRenderTarget | null = null
  private cachedHdrEquirect: DataTexture | null = null
  private hdrLoadPromise: Promise<DataTexture | null> | null = null
  private activeEnvTexture: Texture = new CubeTexture()
  private readonly trackedPmremNodes = new Set<WeakRef<{ value: Texture }>>()
  private nextPmremPruneThreshold = 64
  private disposed = false

  /** 预拉取并内存缓存 1K RGBE HDR 全景图。 */
  prefetchHdr(): Promise<DataTexture | null> {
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

  /** 使用当前渲染器烘焙 PMREM 预积分辐射立方体贴图（HDR 失败时优雅回退程序化棚拍环境）。 */
  async bake(renderer: WebGPURenderer): Promise<CubeRenderTarget> {
    if (!this.pmremGenerator) {
      this.pmremGenerator = new PMREMGenerator(renderer)
    }
    const hdrEquirect = await this.prefetchHdr()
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

  /** 应用已烘焙完成的环境目标并原地刷新全部存活的 `pmremTexture` 节点引用，返回环境纹理。 */
  commitBakedTarget(target: CubeRenderTarget): Texture {
    this.envTarget = target
    const texture = target.texture
    if (this.activeEnvTexture !== texture) {
      this.activeEnvTexture = texture
      for (const ref of this.trackedPmremNodes) {
        const node = ref.deref()
        if (node) node.value = texture
        else this.trackedPmremNodes.delete(ref)
      }
      this.nextPmremPruneThreshold = Math.max(64, this.trackedPmremNodes.size * 2)
    }
    return texture
  }

  /** 创建绑定到当前活动 HDR PMREM 纹理并乘以环境强度的 TSL 采样节点。 */
  readonly samplePmrem = (worldDir: Node<'vec3'>, roughness: Node<'float'>): Node<'vec3'> => {
    const node = pmremTexture(this.activeEnvTexture, worldDir, roughness)
    this.trackedPmremNodes.add(new WeakRef(node as unknown as { value: Texture }))
    if (this.trackedPmremNodes.size >= this.nextPmremPruneThreshold) {
      for (const ref of this.trackedPmremNodes) {
        if (!ref.deref()) this.trackedPmremNodes.delete(ref)
      }
      this.nextPmremPruneThreshold = Math.max(64, this.trackedPmremNodes.size * 2)
    }
    return (node as unknown as Node<'vec3'>).mul(this.intensityUniform)
  }

  /** 释放与当前 GPU 设备绑定的 PMREM 资源（设备丢失恢复时调用，保留内存中的源 HDR）。 */
  releaseDeviceResources(): void {
    this.trackedPmremNodes.clear()
    this.nextPmremPruneThreshold = 64
    this.activeEnvTexture = new CubeTexture()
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

  /** 彻底销毁设备环境资源及内存缓存的原始 HDR 全景图。 */
  dispose(): void {
    this.disposed = true
    this.releaseDeviceResources()
    this.cachedHdrEquirect?.dispose()
    this.cachedHdrEquirect = null
  }
}
