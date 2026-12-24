/**
 * 星座星河（Starry Galaxy）高性能实时动态 WebGPU 渲染调度器。
 * 绑定至 `StarryGalaxyOverlay.vue` 的 `<canvas>`，复用共享 `GPUContext` 并管理设备恢复、异步预编译与按帧绘制。
 */

import { uniform } from 'three/tsl'
import {
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  Vector4,
  type CanvasTarget,
} from 'three/webgpu'
import type { GPUContext } from '../core/GPUContext'
import { computeStarZoomScale, type GalaxyField } from './galaxyField'
import { GalaxyRenderPasses } from './galaxyPasses'
import { createGalaxySky } from './galaxySky'

/** 单帧星河渲染输入参数。 */
export interface GalaxyDrawParams {
  readonly field: GalaxyField
  readonly width: number
  readonly height: number
  readonly dpr: number
  readonly offset: { readonly x: number; readonly y: number }
  readonly zoom: number
  readonly timeSec: number
  readonly selectedIds: ReadonlySet<string>
}

/** 星座星河专用实时 WebGPU 渲染器。 */
export class GalaxyGpuRenderer {
  private readonly ctx: GPUContext
  private canvas: HTMLCanvasElement | null = null
  private target: CanvasTarget | null = null
  private unsubRecovered: (() => void) | null = null
  private compiledEpoch = -1
  private compiling = false
  private disposed = false

  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(0, 1, 1, 0, -10, 10)
  private readonly baseQuad = new PlaneGeometry(2, 2)

  // 全局共享 Uniforms：`uRes = (cssW, cssH, dpr, 1 / dpr)`
  private readonly uniforms = {
    uRes: uniform(new Vector4(1, 1, 1, 1)),
    uTime: uniform(0),
    uView: uniform(new Vector4(0, 0, 1, 1)),
    uBand: uniform(new Vector4(0, 0, 1, 0)),
  }
  private readonly sky = createGalaxySky(this.uniforms)
  private readonly passes = new GalaxyRenderPasses(this.baseQuad, this.uniforms)

  constructor(ctx: GPUContext) {
    this.ctx = ctx
    const sky = new Mesh(this.baseQuad, this.sky.material)
    sky.frustumCulled = false
    this.scene.add(
      sky,
      this.passes.distantMesh,
      this.passes.dustMesh,
      this.passes.meteorMesh,
      this.passes.lineMesh,
      this.passes.starMesh,
    )

    this.unsubRecovered = this.ctx.onRecovered(() => {
      if (this.disposed) return
      this.compiledEpoch = -1
      this.compiling = false
      this.passes.invalidateCaches()
      if (this.target) {
        try {
          this.ctx.detach(this.target)
        } catch {
          /* 忽略旧设备卸载异常 */
        }
        this.target = null
      }
      if (this.canvas) {
        this.target = this.ctx.attach(this.canvas)
      }
    })
  }

  /** 绑定或切换输出 `<canvas>` 表面。 */
  setCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.disposed || this.canvas === canvas) return
    if (this.target) {
      this.ctx.detach(this.target)
      this.target = null
    }
    this.canvas = canvas
    if (canvas && this.ctx.status.value === 'ready') {
      this.target = this.ctx.attach(canvas)
    }
  }

  /** 返回本次是否已提交绘制，预编译期间由调用方保留原有画面。 */
  render(params: GalaxyDrawParams, onCompiled?: () => void): boolean {
    if (this.disposed || !this.canvas || this.ctx.status.value !== 'ready') return false
    if (!this.target) {
      this.target = this.ctx.attach(this.canvas)
    }

    if (this.compiledEpoch !== this.ctx.epoch) {
      if (!this.compiling) {
        this.sky.prepare(this.ctx)
        this.compiling = true
        const targetEpoch = this.ctx.epoch
        this.passes.prepareForPrecompile()
        void this.ctx
          .compileCustomScene(this.scene, this.camera)
          .then(() => {
            if (!this.disposed && this.ctx.epoch === targetEpoch) {
              this.passes.invalidateCaches()
              this.compiledEpoch = targetEpoch
              onCompiled?.()
            }
          })
          .catch(() => {
            if (!this.disposed && this.ctx.epoch === targetEpoch) {
              this.passes.invalidateCaches()
              this.compiledEpoch = -1
            }
          })
          .finally(() => {
            if (this.ctx.epoch === targetEpoch) {
              this.compiling = false
            }
          })
      }
      return false
    }

    const w = Math.max(1, params.width)
    const h = Math.max(1, params.height)
    const safeDpr = Math.max(0.25, params.dpr)
    const pixelW = Math.max(1, Math.round(w * safeDpr))
    const pixelH = Math.max(1, Math.round(h * safeDpr))

    if (this.camera.right !== w || this.camera.top !== h) {
      this.camera.left = 0
      this.camera.right = w
      this.camera.top = h
      this.camera.bottom = 0
      this.camera.updateProjectionMatrix()
    }

    this.uniforms.uRes.value.set(w, h, safeDpr, 1 / safeDpr)
    this.uniforms.uTime.value = params.timeSec
    this.uniforms.uView.value.set(params.offset.x, params.offset.y, params.zoom, computeStarZoomScale(params.zoom))
    // 让尘带与图的主轴有一小段夹角，避免整排节点落在最亮的云脊上。
    const { bounds, bandAngle } = params.field
    const angle = bandAngle - 0.52
    this.uniforms.uBand.value.set(bounds.cx, bounds.cy, Math.cos(angle), Math.sin(angle))
    this.passes.syncAll(params.field, params.selectedIds)

    this.ctx.renderCustomScene(this.target, pixelW, pixelH, this.scene, this.camera)
    return true
  }

  /** 彻底释放 WebGPU `CanvasTarget`、星云缓存、多实例几何缓冲与节点材质。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubRecovered?.()
    this.unsubRecovered = null
    if (this.target) {
      this.ctx.detach(this.target)
      this.target = null
    }
    this.canvas = null
    this.sky.dispose()
    this.baseQuad.dispose()
    this.passes.dispose()
  }
}
