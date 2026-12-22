/**
 * 星座星河（Starry Galaxy）高性能实时动态 WebGPU 渲染调度器。
 * 绑定至 `StarryGalaxyOverlay.vue` 的 `<canvas>`，复用共享 `GPUContext` 并管理设备恢复、异步预编译与按帧绘制。
 */

import { uniform } from 'three/tsl'
import {
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  Vector4,
  type CanvasTarget,
} from 'three/webgpu'
import type { GPUContext } from '../core/GPUContext'
import { computeStarZoomScale, type GalaxyField } from './galaxyField'
import { GalaxyRenderPasses } from './galaxyPasses'

/** 单帧星河渲染输入参数。 */
export interface GalaxyDrawParams {
  readonly field: GalaxyField
  readonly width: number
  readonly height: number
  readonly dpr: number
  readonly offset: { readonly x: number; readonly y: number }
  readonly zoom: number
  readonly timeSec: number
  readonly hoveredStarId: string | null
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
  private readonly uRes = uniform(new Vector4(1, 1, 1, 1))
  private readonly uTime = uniform(0)
  private readonly uView = uniform(new Vector4(0, 0, 1, 1))
  private readonly passes: GalaxyRenderPasses

  constructor(ctx: GPUContext) {
    this.ctx = ctx
    this.passes = new GalaxyRenderPasses(this.baseQuad, {
      uRes: this.uRes,
      uTime: this.uTime,
      uView: this.uView,
    })
    this.scene.add(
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

  /** 按需同步脏缓冲并交由 WebGPU 执行单帧超轻量绘制。 */
  render(params: GalaxyDrawParams, onCompiled?: () => void): void {
    if (this.disposed || !this.canvas || this.ctx.status.value !== 'ready') return
    if (!this.target) {
      this.target = this.ctx.attach(this.canvas)
    }

    if (this.compiledEpoch !== this.ctx.epoch) {
      if (!this.compiling) {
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
      return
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

    this.uRes.value.set(w, h, safeDpr, 1 / safeDpr)
    this.uTime.value = params.timeSec
    this.uView.value.set(params.offset.x, params.offset.y, params.zoom, computeStarZoomScale(params.zoom))
    this.passes.syncAll(params.field, params.hoveredStarId, params.selectedIds)

    this.ctx.renderCustomScene(this.target, pixelW, pixelH, this.scene, this.camera)
  }

  /** 彻底释放 WebGPU `CanvasTarget`、多实例几何缓冲与节点材质。 */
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
    this.baseQuad.dispose()
    this.passes.dispose()
  }
}
