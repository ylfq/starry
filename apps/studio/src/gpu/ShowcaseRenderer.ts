/**
 * 案例库专用的多表面实时 WebGPU 渲染调度器。
 * 复用全局唯一 `GPUContext` 设备并组合 `ShowcaseProgramPool`，
 * 对 PBR 材质案例自动启用 3D IBL 球体视窗，仅对视口内可见表面按需渲染（网格 30fps / 沉浸弹窗 60fps）。
 */

import { ref, watch, type Ref, type WatchStopHandle } from 'vue'
import type { CanvasTarget } from 'three/webgpu'
import type { ShowcaseId } from '../showcase'
import { is3DPreviewMode, type GPUContext, type PreviewMode } from './GPUContext'
import { ShowcaseProgramPool } from './ShowcaseProgramPool'

/** 单个案例预览画布表面的运行时状态。 */
interface ShowcaseSurface {
  readonly key: string
  caseId: ShowcaseId
  canvas: HTMLCanvasElement
  target: CanvasTarget
  width: number
  height: number
  mode: PreviewMode
  yaw: number
  pitch: number
  zoom: number
  envIntensity: number
  autoSpin: boolean
  visible: boolean
  priority: number
  dirty: boolean
  hasDrawn: boolean
}

/** 挂载或更新案例画布表面时的配置参数。 */
export interface ShowcaseSurfaceOptions {
  width: number
  height: number
  mode: PreviewMode
  yaw?: number
  pitch?: number
  zoom?: number
  envIntensity?: number
  autoSpin?: boolean
  visible: boolean
  priority?: number
}

/** 网格多卡并发播放时单帧最多推进的动态卡片数量，采用轮转分片避免同屏多张 3D 卡片瞬间打满 GPU 队列。 */
const MAX_ANIMATED_GRID_DRAWS_PER_TICK = 4

/** 案例库多表面实时渲染与时钟调度器。 */
export class ShowcaseRenderer {
  /** 是否处于播放状态（自动尊重系统 `prefers-reduced-motion` 偏好）。 */
  readonly playing: Ref<boolean>
  /** 当前案例预览时钟（秒），默认停留在具有代表性的画面时刻。 */
  readonly seconds: Ref<number> = ref(2.4)
  /** 已完成编译的案例 ID 集合。 */
  readonly readyIds: Ref<ReadonlySet<ShowcaseId>>
  /** 编译失败的案例 ID 集合。 */
  readonly failedIds: Ref<ReadonlySet<ShowcaseId>>

  private readonly ctx: GPUContext
  private readonly pool: ShowcaseProgramPool
  private readonly surfaces = new Map<string, ShowcaseSurface>()

  private unsubRecovered: (() => void) | null = null
  private stopStatusWatch: WatchStopHandle | null = null
  private rafId = 0
  private lastTick = 0
  private lastDraw = 0
  private gridBatchCursor = 0
  private pausedForModal = false
  private disposed = false

  constructor(ctx: GPUContext) {
    this.ctx = ctx
    const reduceMotion =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.playing = ref(!reduceMotion)

    this.pool = new ShowcaseProgramPool(
      ctx,
      () => this.pickNextCaseToCompile(),
      caseId => this.handleProgramReady(caseId),
    )
    this.readyIds = this.pool.readyIds
    this.failedIds = this.pool.failedIds

    this.unsubRecovered = this.ctx.onRecovered(() => {
      this.pool.reset()
      for (const surface of this.surfaces.values()) {
        surface.target = this.ctx.attach(surface.canvas)
        surface.dirty = true
        surface.hasDrawn = false
      }
      this.pool.pump()
      this.schedule()
    })

    this.stopStatusWatch = watch(this.ctx.status, status => {
      if (status === 'ready') {
        this.pool.pump()
        this.schedule()
      }
    })

    document.addEventListener('visibilitychange', this.handleVisibility)
  }

  private readonly handleVisibility = (): void => {
    if (document.hidden) {
      this.stopRaf()
    } else {
      this.lastTick = 0
      this.schedule()
    }
  }

  /** 切换案例预览播放/暂停状态。 */
  setPlaying(next: boolean): void {
    if (this.playing.value === next) return
    this.playing.value = next
    this.lastTick = 0
    if (next) this.schedule()
  }

  /** 跳转到指定预览时间并立即重绘受影响的动态或自转表面。 */
  setTime(nextSeconds: number): void {
    if (!Number.isFinite(nextSeconds) || nextSeconds < 0) return
    this.seconds.value = nextSeconds
    this.lastTick = 0
    for (const surface of this.surfaces.values()) {
      const program = this.pool.get(surface.caseId)
      const effectiveMode = program?.prefer3DCard && surface.mode === 'plane' && surface.priority > 0 ? 'sphere' : surface.mode
      if (program?.animated || (is3DPreviewMode(effectiveMode) && surface.autoSpin)) {
        surface.dirty = true
      }
    }
    this.schedule()
  }

  /** 沉浸预览弹窗打开时暂停底层网格重绘，将全部 GPU 帧预算留给大图预览。 */
  setModalActive(active: boolean): void {
    if (this.pausedForModal === active) return
    this.pausedForModal = active
    if (!active) {
      for (const surface of this.surfaces.values()) {
        if (surface.priority > 0) surface.dirty = true
      }
      this.pool.pump()
    }
    this.schedule()
  }

  /** 挂载或复用案例预览表面，并触发编译与渲染调度。 */
  attach(key: string, caseId: ShowcaseId, canvas: HTMLCanvasElement, options: ShowcaseSurfaceOptions): void {
    const existing = this.surfaces.get(key)
    if (existing) {
      if (existing.canvas === canvas) {
        this.update(key, { caseId, ...options })
        return
      }
      this.ctx.detach(existing.target)
      this.surfaces.delete(key)
    }

    const surface: ShowcaseSurface = {
      key,
      caseId,
      canvas,
      target: this.ctx.attach(canvas),
      width: Math.max(1, Math.round(options.width)),
      height: Math.max(1, Math.round(options.height)),
      mode: options.mode,
      yaw: options.yaw ?? 0,
      pitch: options.pitch ?? 0.22,
      zoom: options.zoom ?? 1,
      envIntensity: options.envIntensity ?? 1,
      autoSpin: options.autoSpin ?? false,
      visible: options.visible,
      priority: options.priority ?? 1,
      dirty: true,
      hasDrawn: false,
    }
    this.surfaces.set(key, surface)
    this.pool.pump()
    this.schedule()
  }

  /** 局部更新已挂载表面的尺寸、模式、轨道姿态、可见性或绑定案例。 */
  update(key: string, patch: Partial<ShowcaseSurfaceOptions & { caseId: ShowcaseId }>): void {
    const surface = this.surfaces.get(key)
    if (!surface) return
    let changed = false
    if (patch.caseId !== undefined && patch.caseId !== surface.caseId) {
      surface.caseId = patch.caseId
      surface.hasDrawn = false
      changed = true
    }
    if (patch.width !== undefined) {
      const w = Math.max(1, Math.round(patch.width))
      if (surface.width !== w) {
        surface.width = w
        changed = true
      }
    }
    if (patch.height !== undefined) {
      const h = Math.max(1, Math.round(patch.height))
      if (surface.height !== h) {
        surface.height = h
        changed = true
      }
    }
    if (patch.mode !== undefined && surface.mode !== patch.mode) {
      surface.mode = patch.mode
      changed = true
    }
    if (patch.yaw !== undefined && surface.yaw !== patch.yaw) {
      surface.yaw = patch.yaw
      if (is3DPreviewMode(surface.mode)) changed = true
    }
    if (patch.pitch !== undefined && surface.pitch !== patch.pitch) {
      surface.pitch = patch.pitch
      if (is3DPreviewMode(surface.mode)) changed = true
    }
    if (patch.zoom !== undefined && surface.zoom !== patch.zoom) {
      surface.zoom = patch.zoom
      if (is3DPreviewMode(surface.mode)) changed = true
    }
    if (patch.envIntensity !== undefined && surface.envIntensity !== patch.envIntensity) {
      surface.envIntensity = patch.envIntensity
      changed = true
    }
    if (patch.autoSpin !== undefined && surface.autoSpin !== patch.autoSpin) {
      surface.autoSpin = patch.autoSpin
      changed = true
    }
    if (patch.visible !== undefined && surface.visible !== patch.visible) {
      surface.visible = patch.visible
      if (patch.visible) changed = true
    }
    if (patch.priority !== undefined && surface.priority !== patch.priority) {
      surface.priority = patch.priority
      changed = true
    }
    if (changed) {
      surface.dirty = true
      this.pool.pump()
      this.schedule()
    }
  }

  /** 卸载并释放指定键对应的案例预览表面。 */
  detach(key: string, canvas?: HTMLCanvasElement): void {
    const surface = this.surfaces.get(key)
    if (!surface) return
    if (canvas && surface.canvas !== canvas) return
    this.ctx.detach(surface.target)
    this.surfaces.delete(key)
  }

  private isSurfaceActive(surface: ShowcaseSurface): boolean {
    if (!surface.visible) return false
    if (this.pausedForModal && surface.priority > 0) return false
    return true
  }

  private pickNextCaseToCompile(): ShowcaseId | undefined {
    let best: ShowcaseSurface | undefined
    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      if (this.pool.isSettled(surface.caseId)) continue
      if (!best || surface.priority < best.priority) best = surface
    }
    return best?.caseId
  }

  private handleProgramReady(caseId: ShowcaseId): void {
    for (const surface of this.surfaces.values()) {
      if (surface.caseId === caseId) surface.dirty = true
    }
    this.schedule()
  }

  private effectiveModeFor(surface: ShowcaseSurface, prefer3DCard: boolean): PreviewMode {
    // 网格卡片（priority > 0）在平面视图下遇到受光 3D 物理材质时，自动以 3D 光照球体呈现真实反射质感
    if (prefer3DCard && surface.mode === 'plane' && surface.priority > 0) return 'sphere'
    return surface.mode
  }

  private hasActiveAnimation(): boolean {
    if (!this.playing.value) return false
    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      const program = this.pool.get(surface.caseId)
      if (!program) continue
      const mode = this.effectiveModeFor(surface, program.prefer3DCard)
      if (program.animated || (is3DPreviewMode(mode) && surface.autoSpin)) return true
    }
    return false
  }

  private hasPendingDraw(): boolean {
    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      if (surface.dirty && this.pool.get(surface.caseId)) return true
    }
    return false
  }

  private stopRaf(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }

  private schedule(): void {
    if (this.disposed || this.rafId || document.hidden || this.ctx.status.value !== 'ready') return
    if (!this.hasPendingDraw() && !this.hasActiveAnimation()) return
    this.rafId = window.requestAnimationFrame(now => {
      this.rafId = 0
      this.tick(now)
    })
  }

  /** 执行单帧节流绘制与时间推进（沉浸弹窗 60fps，网格卡片 24fps 并按预算轮转分片避免 GPU 尖峰）。 */
  private tick(now: number): void {
    if (this.disposed || document.hidden || this.ctx.status.value !== 'ready') return

    const animated = this.hasActiveAnimation()
    const hasPending = this.hasPendingDraw()
    if (!animated && !hasPending) return

    const frameInterval = this.pausedForModal ? 1000 / 60 - 1 : 1000 / 24 - 1
    const shouldStep = animated && (this.lastDraw === 0 || now - this.lastDraw >= frameInterval)

    if (shouldStep) {
      if (this.lastTick > 0) {
        const dt = Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000))
        this.seconds.value += dt
      }
      this.lastTick = now
      this.lastDraw = now
    } else if (!animated) {
      this.lastTick = 0
    }

    const t = this.seconds.value
    const immediateQueue: { surface: ShowcaseSurface; mode: PreviewMode; is3D: boolean }[] = []
    const animatedGridQueue: { surface: ShowcaseSurface; mode: PreviewMode; is3D: boolean }[] = []

    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      const program = this.pool.get(surface.caseId)
      if (!program) continue
      const mode = this.effectiveModeFor(surface, program.prefer3DCard)
      const is3D = is3DPreviewMode(mode)
      const needsAnimatedFrame = shouldStep && (program.animated || (is3D && surface.autoSpin))
      if (!surface.dirty && !needsAnimatedFrame) continue

      // 首帧、尺寸/参数变脏或沉浸弹窗表面优先立即绘制；常规网格动态帧按配额轮转分摊 GPU 负载
      if (surface.dirty || surface.priority === 0 || !surface.hasDrawn) {
        immediateQueue.push({ surface, mode, is3D })
      } else {
        animatedGridQueue.push({ surface, mode, is3D })
      }
    }

    const drawItem = (item: { surface: ShowcaseSurface; mode: PreviewMode; is3D: boolean }): void => {
      const { surface, mode, is3D } = item
      const program = this.pool.get(surface.caseId)
      if (!program) return
      program.store.seconds.value = t
      if (program.sphere) program.sphere.value = is3D ? 1 : 0
      const yaw = is3D ? surface.yaw + (surface.autoSpin ? t * 0.38 : 0) : 0
      this.ctx.drawSurface(surface.target, surface.width, surface.height, program.material, mode, yaw, {
        pitch: surface.pitch,
        zoom: surface.zoom,
        envIntensity: surface.envIntensity,
        pbrScene: program.pbrScene,
      })
      surface.dirty = false
      surface.hasDrawn = true
    }

    for (const item of immediateQueue) {
      drawItem(item)
    }

    const gridCount = animatedGridQueue.length
    if (gridCount > 0) {
      const budget = Math.min(gridCount, MAX_ANIMATED_GRID_DRAWS_PER_TICK)
      const start = this.gridBatchCursor % gridCount
      for (let i = 0; i < budget; i++) {
        drawItem(animatedGridQueue[(start + i) % gridCount]!)
      }
      this.gridBatchCursor = (start + budget) % gridCount
    }

    if (this.hasPendingDraw() || this.hasActiveAnimation()) {
      this.schedule()
    }
  }

  /** 停止调度并释放所有案例表面与着色器程序。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopRaf()
    document.removeEventListener('visibilitychange', this.handleVisibility)
    this.unsubRecovered?.()
    this.unsubRecovered = null
    this.stopStatusWatch?.()
    this.stopStatusWatch = null
    for (const surface of this.surfaces.values()) {
      this.ctx.detach(surface.target)
    }
    this.surfaces.clear()
    this.pool.dispose()
  }
}
