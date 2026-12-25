/**
 * 案例库专用的多表面实时 WebGPU 渲染调度器。
 * 复用全局唯一 `GPUContext` 设备并组合 `ShowcaseProgramPool`，静态卡片休眠零帧循环开销。
 */

import { ref, watch, type Ref, type WatchStopHandle } from 'vue'
import type { CanvasTarget } from 'three/webgpu'
import type { ShowcaseId } from '../../showcase'
import type { GPUContext } from '../core/GPUContext'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  is3DPreviewMode,
  isRotatablePreviewMode,
  type PreviewMode,
  type ToneMappingMode,
} from '../types'
import { ShowcaseProgramPool, type CompiledShowcaseProgram } from './ShowcaseProgramPool'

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
  hovered: boolean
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

const DEFAULT_SHOWCASE_SECONDS = 2.4
const AUTO_SPIN_SPEED = 0.38
const CARD_HOVER_SPIN_SPEED = 0.48

/** 案例库多表面实时渲染与时钟调度器。 */
export class ShowcaseRenderer {
  readonly playing: Ref<boolean>
  readonly seconds: Ref<number> = ref(DEFAULT_SHOWCASE_SECONDS)
  readonly readyIds: Ref<ReadonlySet<ShowcaseId>>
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
  private toneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING
  private exposure = DEFAULT_EXPOSURE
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

  /** 切换案例预览播放/暂停状态；恢复播放时重置帧间隔计时并立即调度下一帧。 */
  setPlaying(next: boolean): void {
    if (this.playing.value === next) return
    this.playing.value = next
    this.lastTick = 0
    this.lastDraw = 0
    if (next) this.schedule()
  }

  getSurfaceYaw(key: string): number {
    return this.surfaces.get(key)?.yaw ?? 0
  }

  /** 跳转到指定时间轴秒数并标记受控动态大预览表面为脏以即时刷新。 */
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

  /** 切换全局色调映射算法：在后台重新预热各案例材质，完成后无缝刷新。 */
  setToneMapping(mode: ToneMappingMode): void {
    if (this.toneMapping === mode) return
    this.toneMapping = mode
    this.pool.setToneMapping(mode)
  }

  /** 更新全局曝光倍率并标记全部可见案例表面重绘。 */
  setExposure(nextExposure: number): void {
    const clamped = clampExposure(nextExposure)
    if (Object.is(this.exposure, clamped)) return
    this.exposure = clamped
    for (const surface of this.surfaces.values()) {
      surface.dirty = true
    }
    this.schedule()
  }

  /** 通知渲染器是否进入案例大弹窗态：弹窗打开时暂停后台网格渲染，关闭后恢复未绘卡片调度。 */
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

  /** 将某个案例预览画布挂接到共享 WebGPU 设备，按 `priority` 区分大弹窗（0）与网格卡片（1）。 */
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

  /** 增量更新指定预览表面的尺寸、几何体形态、旋转姿态、悬停态或可见性，并按需触发重绘。 */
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

  private tick(now: number): void {
    if (this.disposed || document.hidden || this.ctx.status.value !== 'ready') return

    const animated = this.hasActiveAnimation()
    const hasPending = this.hasPendingDraw()
    if (!animated && !hasPending) {
      this.lastTick = 0
      this.lastDraw = 0
      return
    }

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
        toneMapping: program.toneMapping,
        exposure: this.exposure,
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
