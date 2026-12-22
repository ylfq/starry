/**
 * 主预览帧耗时与调度遥测采集器（供自适应分辨率控制器消费）。
 * 封装动画/交互/静态绘制原因归类、WebGPU 队列完成探针防重入与事件分发。
 */

import type { GPUContext } from '../core/GPUContext'
import type { MainDrawReason, MainFrameMetrics } from '../types'

/** 主预览渲染帧遥测追踪器。 */
export class FrameTelemetry {
  private readonly ctx: GPUContext
  private readonly listeners = new Set<(metrics: MainFrameMetrics) => void>()

  private dirtyFromAnimation = false
  private dirtyFromInteraction = false
  private lastAnimDrawMs = 0
  private wakeScheduledAt = 0
  private gpuProbeInFlight = false
  private disposed = false

  constructor(ctx: GPUContext) {
    this.ctx = ctx
  }

  /** 订阅主预览帧渲染耗时与尺寸遥测回调（返回取消订阅函数）。 */
  subscribe(listener: (metrics: MainFrameMetrics) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  markAnimation(): void {
    this.dirtyFromAnimation = true
  }

  markInteraction(): void {
    this.dirtyFromInteraction = true
  }

  noteWakeScheduled(now: number): void {
    this.wakeScheduledAt = now
  }

  consumeRafDelay(tickStart: number): number {
    const delay = this.wakeScheduledAt > 0 ? Math.max(0, tickStart - this.wakeScheduledAt) : 0
    this.wakeScheduledAt = 0
    return delay
  }

  /** 读取并清零当前主帧绘制原因标记。 */
  consumeDrawReason(): MainDrawReason {
    const reason: MainDrawReason = this.dirtyFromInteraction
      ? 'interactive'
      : this.dirtyFromAnimation
        ? 'animation'
        : 'static'
    this.dirtyFromInteraction = false
    this.dirtyFromAnimation = false
    return reason
  }

  /** 记录主帧绘制完成，并在存在订阅者时发射同步或异步 WebGPU 队列完成遥测。 */
  recordMainDraw(
    drawStart: number,
    drawEnd: number,
    rafDelayMs: number,
    reason: MainDrawReason,
    width: number,
    height: number,
    programSwitched: boolean,
  ): void {
    const cpuMs = drawEnd - drawStart
    const intervalMs =
      reason === 'animation' && this.lastAnimDrawMs > 0 && drawEnd - this.lastAnimDrawMs < 500
        ? drawEnd - this.lastAnimDrawMs
        : null
    this.lastAnimDrawMs = reason === 'animation' ? drawEnd : 0

    if (this.listeners.size === 0) return

    const gpuDone = !this.gpuProbeInFlight ? this.ctx.onQueueSubmittedWorkDone() : null
    if (gpuDone) {
      this.gpuProbeInFlight = true
      const probeEpoch = this.ctx.epoch
      void gpuDone
        .then(() => {
          this.gpuProbeInFlight = false
          if (this.disposed || this.ctx.epoch !== probeEpoch) return
          const finishNow = performance.now()
          this.emit({
            timestamp: finishNow,
            cpuMs,
            rafDelayMs,
            workMs: Math.max(cpuMs, finishNow - drawStart),
            intervalMs,
            reason,
            width,
            height,
            programSwitched,
          })
        })
        .catch(() => {
          this.gpuProbeInFlight = false
        })
      return
    }

    this.emit({
      timestamp: drawEnd,
      cpuMs,
      rafDelayMs,
      workMs: this.gpuProbeInFlight ? null : cpuMs,
      intervalMs,
      reason,
      width,
      height,
      programSwitched,
    })
  }

  reset(): void {
    this.dirtyFromAnimation = false
    this.dirtyFromInteraction = false
    this.lastAnimDrawMs = 0
    this.wakeScheduledAt = 0
    this.gpuProbeInFlight = false
  }

  dispose(): void {
    this.disposed = true
    this.reset()
    this.listeners.clear()
  }

  private emit(metrics: MainFrameMetrics): void {
    for (const listener of this.listeners) {
      listener(metrics)
    }
  }
}
