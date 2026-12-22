/**
 * 案例库专用的多表面实时 WebGPU 渲染调度器。
 * 复用全局唯一 `GPUContext` 设备并组合 `ShowcaseProgramPool`：
 * - 网格卡片默认静态单帧呈现高分辨率代表画面，仅在鼠标悬停到「动态案例」时按 60fps 独立推进该卡片时钟；
 * - 静态卡片与未悬停态完全休眠（0 帧循环开销），将 GPU 预算集中于高分辨率超采样与沉浸预览弹窗。
 */

import { ref, watch, type Ref, type WatchStopHandle } from 'vue'
import type { CanvasTarget } from 'three/webgpu'
import type { ShowcaseId } from '../showcase'
import { is3DPreviewMode, type GPUContext, type PreviewMode } from './GPUContext'
import { ShowcaseProgramPool, type CompiledShowcaseProgram } from './ShowcaseProgramPool'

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
  /** 仅网格卡片使用：悬停态为 true 且案例本身为动态时才启用实时帧循环。 */
  hovered: boolean
  /** 网格卡片专属时钟（秒），悬停离开后定格当前画面、再次悬停无缝续播且不干扰其他卡片。 */
  localSeconds: number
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
  hovered?: boolean
  visible: boolean
  priority?: number
}

/** 案例初始定格的代表时刻（秒），避免动态噪声/裂隙停在空白或单调的 t=0 帧。 */
const DEFAULT_SHOWCASE_SECONDS = 2.4
/** 沉浸预览弹窗 3D 自动旋转角速度（弧度/秒）。 */
const AUTO_SPIN_SPEED = 0.38
/** 案例卡片悬停时的 3D 几何旋转角速度（弧度/秒）。 */
const CARD_HOVER_SPIN_SPEED = 0.48

/** 判断几何体在自动展示与悬停预览时是否适合水平自转（球体、水晶、方块、环结旋转；布面与平面保持正向）。 */
export function isRotatablePreviewMode(mode: PreviewMode): boolean {
  return mode === 'sphere' || mode === 'crystal' || mode === 'box' || mode === 'torus'
}

/** 案例库多表面实时渲染与时钟调度器。 */
export class ShowcaseRenderer {
  /** 沉浸预览弹窗是否处于播放状态（自动尊重系统 `prefers-reduced-motion` 偏好）。 */
  readonly playing: Ref<boolean>
  /** 沉浸预览弹窗当前时钟（秒）。 */
  readonly seconds: Ref<number> = ref(DEFAULT_SHOWCASE_SECONDS)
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
  private pausedForModal = false
  private disposed = false

  private readonly reduceMotion: boolean

  constructor(ctx: GPUContext) {
    this.ctx = ctx
    this.reduceMotion =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.playing = ref(!this.reduceMotion)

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
        try {
          this.ctx.detach(surface.target)
        } catch {
          /* 忽略旧设备卸载异常 */
        }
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
      this.lastTick = 0
      this.lastDraw = 0
    } else {
      this.lastTick = 0
      this.lastDraw = 0
      this.schedule()
    }
  }

  /** 切换沉浸预览弹窗的播放/暂停状态。 */
  setPlaying(next: boolean): void {
    if (this.playing.value === next) return
    this.playing.value = next
    this.lastTick = 0
    this.lastDraw = 0
    if (next) this.schedule()
  }

  /** 读取指定预览表面当前累计的实际水平旋转角（弧度），供 3D 交互起手无缝衔接。 */
  getSurfaceYaw(key: string): number {
    return this.surfaces.get(key)?.yaw ?? 0
  }

  /** 跳转到指定预览时间并立即重绘沉浸弹窗表面（仅重置着色器时钟，不打断当前 3D 视角角度）。 */
  setTime(nextSeconds: number): void {
    if (!Number.isFinite(nextSeconds) || nextSeconds < 0) return
    this.seconds.value = nextSeconds
    this.lastTick = 0
    this.lastDraw = 0
    for (const surface of this.surfaces.values()) {
      if (surface.priority > 0) continue
      const program = this.pool.get(surface.caseId)
      if (program?.animated) {
        surface.dirty = true
      }
    }
    this.schedule()
  }

  /** 沉浸预览弹窗打开时暂停底层网格重绘，将全部 GPU 帧预算留给大图预览。 */
  setModalActive(active: boolean): void {
    if (this.pausedForModal === active) return
    this.pausedForModal = active
    this.lastTick = 0
    this.lastDraw = 0
    if (!active) {
      for (const surface of this.surfaces.values()) {
        if (surface.priority > 0 && !surface.hasDrawn) surface.dirty = true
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
      hovered: options.hovered ?? false,
      localSeconds: DEFAULT_SHOWCASE_SECONDS,
      visible: options.visible,
      priority: options.priority ?? 1,
      dirty: true,
      hasDrawn: false,
    }
    this.surfaces.set(key, surface)
    this.pool.pump()
    this.schedule()
  }

  /** 局部更新已挂载表面的尺寸、模式、轨道姿态、悬停态、可见性或绑定案例。 */
  update(key: string, patch: Partial<ShowcaseSurfaceOptions & { caseId: ShowcaseId }>): void {
    const surface = this.surfaces.get(key)
    if (!surface) return
    let changed = false
    let hoverActivated = false

    if (patch.caseId !== undefined && patch.caseId !== surface.caseId) {
      surface.caseId = patch.caseId
      surface.localSeconds = DEFAULT_SHOWCASE_SECONDS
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
    if (patch.hovered !== undefined && surface.hovered !== patch.hovered) {
      surface.hovered = patch.hovered
      if (patch.hovered) {
        hoverActivated = true
      } else if (!this.hasActiveAnimation()) {
        this.lastTick = 0
        this.lastDraw = 0
      }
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
    } else if (hoverActivated) {
      this.lastTick = 0
      this.lastDraw = 0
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
    if (!this.hasActiveAnimation()) {
      this.lastTick = 0
      this.lastDraw = 0
    }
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
      if (!best) {
        best = surface
        continue
      }
      if (surface.priority !== best.priority) {
        if (surface.priority < best.priority) best = surface
        continue
      }
      // 同优先级网格卡片中，鼠标当前悬停的案例优先编译
      if (surface.hovered && !best.hovered) {
        best = surface
      }
    }
    return best?.caseId
  }

  private handleProgramReady(caseId: ShowcaseId): void {
    for (const surface of this.surfaces.values()) {
      if (surface.caseId === caseId) surface.dirty = true
    }
    this.schedule()
  }

  private isSurfaceAnimating(surface: ShowcaseSurface, program: CompiledShowcaseProgram): boolean {
    const canSpin = isRotatablePreviewMode(surface.mode) && surface.autoSpin
    if (surface.priority === 0) {
      if (!this.playing.value) return false
      return program.animated || canSpin
    }
    // 网格卡片：悬停时按需动态渲染；遵循系统减少动态偏好（`prefers-reduced-motion`）
    if (this.reduceMotion) return false
    return surface.hovered && (program.animated || canSpin)
  }

  private hasActiveAnimation(): boolean {
    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      const program = this.pool.get(surface.caseId)
      if (!program) continue
      if (this.isSurfaceAnimating(surface, program)) return true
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

  /** 执行单帧按需绘制与独立时钟推进（静态/未悬停卡片零帧循环开销，悬停动态卡与沉浸弹窗 60fps 流畅渲染）。 */
  private tick(now: number): void {
    if (this.disposed || document.hidden || this.ctx.status.value !== 'ready') return

    const animated = this.hasActiveAnimation()
    const hasPending = this.hasPendingDraw()
    if (!animated && !hasPending) {
      this.lastTick = 0
      this.lastDraw = 0
      return
    }

    // 同一时刻最多仅有 1 张悬停动态卡片或 1 个沉浸预览弹窗处于动画态，可直接享受完整 60fps 流畅度
    const frameInterval = 1000 / 60 - 1
    const shouldStep = animated && (this.lastDraw === 0 || now - this.lastDraw >= frameInterval)

    let dt = 0
    if (shouldStep) {
      dt = this.lastTick > 0 ? Math.min(0.05, Math.max(0, (now - this.lastTick) / 1000)) : 1 / 60
      if (this.pausedForModal) {
        const modalSurface = this.surfaces.get('modal')
        const modalProgram = modalSurface ? this.pool.get(modalSurface.caseId) : undefined
        if (modalProgram?.animated) {
          this.seconds.value += dt
        }
      }
      this.lastTick = now
      this.lastDraw = now
    } else if (!animated) {
      this.lastTick = 0
      this.lastDraw = 0
    }

    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceActive(surface)) continue
      const program = this.pool.get(surface.caseId)
      if (!program) continue

      const mode = surface.mode
      const is3D = is3DPreviewMode(mode)
      const surfaceAnimating = this.isSurfaceAnimating(surface, program)
      const needsAnimatedFrame = shouldStep && surfaceAnimating
      if (!surface.dirty && !needsAnimatedFrame) continue

      if (surface.priority > 0) {
        if (needsAnimatedFrame) {
          if (program.animated) surface.localSeconds += dt
          if (isRotatablePreviewMode(mode) && surface.autoSpin) {
            surface.yaw += dt * CARD_HOVER_SPIN_SPEED
          }
        }
      } else if (isRotatablePreviewMode(mode) && surface.autoSpin && shouldStep && this.playing.value) {
        // 以增量积分更新实际朝向角，确保随时拖动/滚轮/暂停都能从当前真实角度无缝续接
        surface.yaw += dt * AUTO_SPIN_SPEED
      }

      const t = surface.priority === 0 ? this.seconds.value : surface.localSeconds
      program.store.seconds.value = t
      if (program.sphere) program.sphere.value = is3D ? 1 : 0
      const yaw = is3D ? surface.yaw : 0
      this.ctx.drawSurface(surface.target, surface.width, surface.height, program.material, mode, yaw, {
        pitch: surface.pitch,
        zoom: surface.zoom,
        envIntensity: surface.envIntensity,
        pbrScene: program.pbrScene,
      })
      surface.dirty = false
      surface.hasDrawn = true
    }

    if (this.hasPendingDraw() || this.hasActiveAnimation()) {
      this.schedule()
    } else {
      this.lastTick = 0
      this.lastDraw = 0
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
