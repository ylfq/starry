/**
 * 异步并发着色器程序 LRU 缓存。
 * 按「用途 + 目标节点祖先子图结构 + 编译期开关」复用已编译 `NodeMaterial`，借助 `compileAsync` 在后台预编译，避免阻塞主线程。
 */

import type { NodeMaterial, UniformNode } from 'three/webgpu'
import type { GPUContext } from './GPUContext'
import type { UniformStore } from './UniformStore'

/** 单条已预编译就绪的着色器程序记录。 */
export interface CompiledProgram {
  readonly fullKey: string
  readonly material: NodeMaterial
  readonly sphere: UniformNode<'float', number> | null
  readonly pbrScene: boolean
  readonly uniforms: Set<string>
}

/** 排队等待异步编译的着色器任务。 */
interface PendingJob {
  fullKey: string
  priority: number
  epoch: number
  build: () => CompiledProgram
}

const MAX_PROGRAMS = 64
const MAX_CONCURRENT = 1

/** 按优先级调度异步预编译与 LRU 淘汰的着色器程序缓存。 */
export class ProgramCache {
  private readonly ready = new Map<string, CompiledProgram>()
  private readonly queued = new Map<string, PendingJob>()
  private readonly inFlight = new Set<string>()
  private readonly failedKeys = new Set<string>()
  private readonly ctx: GPUContext
  private readonly store: UniformStore
  private readonly onReady: (fullKey: string) => void
  private readonly onFailed: ((fullKey: string) => void) | undefined
  private readonly getPinnedKeys: (() => ReadonlySet<string>) | undefined
  /** 清空代次；防止清空前启动的编译任务在完成后污染新缓存。 */
  private generation = 0
  private pumpTimer = 0

  constructor(
    ctx: GPUContext,
    store: UniformStore,
    onReady: (fullKey: string) => void,
    options?: {
      onFailed?: (fullKey: string) => void
      getPinnedKeys?: () => ReadonlySet<string>
    },
  ) {
    this.ctx = ctx
    this.store = store
    this.onReady = onReady
    this.onFailed = options?.onFailed
    this.getPinnedKeys = options?.getPinnedKeys
  }

  /** 判断指定程序键在当前代次下是否已编译失败（防止动画/交互期间无限重编译循环）。 */
  isFailed(fullKey: string): boolean {
    return this.failedKeys.has(fullKey)
  }

  /** 读取已编译程序并刷新其 LRU 活跃顺序。 */
  get(fullKey: string): CompiledProgram | undefined {
    const hit = this.ready.get(fullKey)
    if (!hit) return undefined
    this.ready.delete(fullKey)
    this.ready.set(fullKey, hit)
    return hit
  }

  /** 请求目标键对应的程序：命中则立即返回，未命中则按更高优先级入队异步预编译。 */
  request(fullKey: string, priority: number, build: () => CompiledProgram): CompiledProgram | undefined {
    const hit = this.get(fullKey)
    if (hit) return hit

    if (this.inFlight.has(fullKey) || this.failedKeys.has(fullKey)) return undefined

    const existing = this.queued.get(fullKey)
    if (existing) {
      if (priority < existing.priority) existing.priority = priority
      existing.build = build
    } else {
      this.queued.set(fullKey, { fullKey, priority, epoch: this.ctx.epoch, build })
    }
    this.schedulePump()
    return undefined
  }

  /** 将编译启动让渡到下一宏任务，确保新拖入的节点卡片与骨架占位先完成首帧绘制而不被 TSL 构建阻塞。 */
  private schedulePump(): void {
    if (this.pumpTimer || this.ctx.status.value !== 'ready') return
    if (this.inFlight.size >= MAX_CONCURRENT || this.queued.size === 0) return
    this.pumpTimer = window.setTimeout(() => {
      this.pumpTimer = 0
      this.pumpOne()
    }, 0)
  }

  private pumpOne(): void {
    if (this.ctx.status.value !== 'ready') return
    if (this.inFlight.size >= MAX_CONCURRENT || this.queued.size === 0) return

    let next: PendingJob | undefined
    for (const job of this.queued.values()) {
      if (!next || job.priority < next.priority) next = job
    }
    if (!next) return
    this.queued.delete(next.fullKey)
    if (next.epoch !== this.ctx.epoch) {
      this.schedulePump()
      return
    }
    void this.compileJob(next)
    // 若仍有配额与待编译任务，在下一宏任务继续派发，避免单帧连续执行多个同步 TSL→WGSL 构建
    if (this.inFlight.size < MAX_CONCURRENT && this.queued.size > 0) {
      this.schedulePump()
    }
  }

  private async compileJob(job: PendingJob): Promise<void> {
    const startGen = this.generation
    const startEpoch = this.ctx.epoch
    this.inFlight.add(job.fullKey)
    let built: CompiledProgram | undefined
    try {
      built = job.build()
      await this.ctx.compileMaterial(built.material, built.pbrScene)
      if (this.generation !== startGen || this.ctx.epoch !== startEpoch || this.ready.has(job.fullKey)) {
        this.disposeEntry(built)
        return
      }
      this.insert(built, this.getPinnedKeys?.())
      built = undefined
      this.onReady(job.fullKey)
    } catch {
      if (built) this.disposeEntry(built)
      if (this.generation === startGen && this.ctx.epoch === startEpoch) {
        this.failedKeys.add(job.fullKey)
        this.onFailed?.(job.fullKey)
      }
    } finally {
      if (this.generation === startGen && this.ctx.epoch === startEpoch) {
        this.inFlight.delete(job.fullKey)
      }
      this.schedulePump()
    }
  }

  /** 插入新编译程序并在超出容量上限时按 LRU 淘汰最久未使用的非锁定条目。 */
  private insert(program: CompiledProgram, pinned?: ReadonlySet<string>): void {
    this.ready.set(program.fullKey, program)
    while (this.ready.size > MAX_PROGRAMS) {
      let victimKey: string | undefined
      for (const key of this.ready.keys()) {
        if (!pinned?.has(key)) {
          victimKey = key
          break
        }
      }
      victimKey ??= this.ready.keys().next().value
      if (!victimKey || victimKey === program.fullKey) break
      const victim = this.ready.get(victimKey)
      this.ready.delete(victimKey)
      if (victim) this.disposeEntry(victim)
    }
  }

  /** 释放单条程序的材质与关联 uniform 引用计数。 */
  private disposeEntry(entry: CompiledProgram): void {
    entry.material.dispose()
    this.store.release(entry.uniforms)
  }

  /** 清空队列与全部已缓存程序，并递增代次废弃在途编译。 */
  clear(): void {
    this.generation++
    if (this.pumpTimer) {
      window.clearTimeout(this.pumpTimer)
      this.pumpTimer = 0
    }
    this.queued.clear()
    this.inFlight.clear()
    this.failedKeys.clear()
    for (const entry of this.ready.values()) {
      this.disposeEntry(entry)
    }
    this.ready.clear()
  }
}
