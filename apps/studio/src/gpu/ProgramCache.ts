/**
 * 异步并发着色器程序 LRU 缓存。
 * 按「用途 + 目标节点祖先子图结构」复用已编译材质，借助 `compileAsync` 在后台预编译，避免阻塞主线程。
 */

import type { MeshBasicNodeMaterial, UniformNode } from 'three/webgpu'
import type { GPUContext } from './GPUContext'
import type { UniformStore } from './UniformStore'

/** 单条已预编译就绪的着色器程序记录。 */
export interface CompiledProgram {
  readonly fullKey: string
  readonly material: MeshBasicNodeMaterial
  readonly sphere: UniformNode<'float', number> | null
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
const MAX_CONCURRENT = 3

/** 按优先级调度并发预编译与 LRU 淘汰的着色器程序缓存。 */
export class ProgramCache {
  private readonly ready = new Map<string, CompiledProgram>()
  private readonly queued = new Map<string, PendingJob>()
  private readonly inFlight = new Set<string>()
  private readonly ctx: GPUContext
  private readonly store: UniformStore
  private readonly onReady: (fullKey: string) => void
  /** 清空代次；防止清空前启动的编译任务在完成后污染新缓存。 */
  private generation = 0

  constructor(ctx: GPUContext, store: UniformStore, onReady: (fullKey: string) => void) {
    this.ctx = ctx
    this.store = store
    this.onReady = onReady
  }

  /** 读取已编译程序并刷新其 LRU 活跃顺序。 */
  get(fullKey: string): CompiledProgram | undefined {
    const hit = this.ready.get(fullKey)
    if (!hit) return undefined
    this.ready.delete(fullKey)
    this.ready.set(fullKey, hit)
    return hit
  }

  /** 判断指定程序键当前是否处于队列等待或编译中。 */
  isPending(fullKey: string): boolean {
    return this.inFlight.has(fullKey) || this.queued.has(fullKey)
  }

  /** 请求指定程序：命中缓存直接返回，否则按优先级（数字越小越优先）入队异步预编译。 */
  request(fullKey: string, priority: number, build: () => CompiledProgram): CompiledProgram | undefined {
    const cached = this.get(fullKey)
    if (cached) return cached
    if (this.inFlight.has(fullKey)) return undefined

    const existing = this.queued.get(fullKey)
    if (existing) {
      if (priority < existing.priority) existing.priority = priority
      existing.build = build
      return undefined
    }

    this.queued.set(fullKey, {
      fullKey,
      priority,
      epoch: this.ctx.epoch,
      build,
    })
    this.pump()
    return undefined
  }

  /** 持续取出最高优先级任务，保持并发编译数不超过 `MAX_CONCURRENT`。 */
  private pump(): void {
    if (this.ctx.status.value !== 'ready') return
    while (this.inFlight.size < MAX_CONCURRENT && this.queued.size > 0) {
      let best: PendingJob | undefined
      for (const job of this.queued.values()) {
        if (!best || job.priority < best.priority) best = job
      }
      if (!best) break
      this.queued.delete(best.fullKey)
      void this.compileJob(best)
    }
  }

  /** 执行单次异步管线预编译，并在完成后校验代次与设备 epoch 避免脏写。 */
  private async compileJob(job: PendingJob): Promise<void> {
    const startGen = this.generation
    const startEpoch = this.ctx.epoch
    if (job.epoch !== startEpoch || this.ctx.status.value !== 'ready') return

    this.inFlight.add(job.fullKey)
    let built: CompiledProgram | undefined
    try {
      built = job.build()
      await this.ctx.compileMaterial(built.material)
      if (this.generation !== startGen || this.ctx.epoch !== startEpoch || this.ready.has(job.fullKey)) {
        this.disposeEntry(built)
        return
      }
      this.insert(built)
      built = undefined
      this.onReady(job.fullKey)
    } catch {
      if (built) this.disposeEntry(built)
    } finally {
      this.inFlight.delete(job.fullKey)
      this.pump()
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
    this.queued.clear()
    for (const entry of this.ready.values()) {
      this.disposeEntry(entry)
    }
    this.ready.clear()
  }
}
