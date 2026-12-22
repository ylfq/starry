/**
 * 节点数值读数计算内核。
 * 将所有无空间依赖的标量输出及已连接属性的上游端口合并为单次 Compute Shader 调用，
 * 通过双缓冲 `ReadbackBuffer` 异步回传，并用序列号与设备代次防止过期回读覆盖最新值。
 */

import { ref, type Ref } from 'vue'
import { Fn, instancedArray, vec2 } from 'three/tsl'
import { ReadbackBuffer, type ComputeNode, type StorageBufferNode } from 'three/webgpu'
import type { AggregateNodeDef, GraphIndex, MaterialDefinitions } from '../../graph'
import { laneType } from '../../math'
import type { GPUContext } from '../core/GPUContext'
import type { UniformStore } from '../core/UniformStore'
import { buildExpression } from '../shading/ExpressionBuilder'
import { alignCapacity, encodeValue } from './ReadoutEncoder'
import { formatTypedScalar, type PortReadout, type ReadoutItem } from './ReadoutPlanner'

/** 双缓冲异步回读槽位状态。 */
interface ReadbackSlot {
  buffer: ReadbackBuffer
  capacity: number
  busy: boolean
}

/** WebGPU 计算着色器数值回读管理器。 */
export class ReadoutKernel {
  /** 各标量读数节点的格式化文本映射（nodeId → 字符串）。 */
  readonly values: Ref<Record<string, string>> = ref({})
  /** 各已连接非空间输出端口的原始数值映射（portKey → PortReadout）。 */
  readonly portValues: Ref<Record<string, PortReadout>> = ref({})
  /** 当双槽位同时忙碌而跳过本次派发时置位，槽位释放后自动补采一帧。 */
  needsCatchup = false

  private readonly ctx: GPUContext
  private readonly store: UniformStore
  private readonly onCatchup: () => void

  private kernelKey = ''
  private compiledKernelKey = ''
  private compilingKernelKey = ''
  private failedKernelKey = ''
  private compileTimer = 0
  private computeNode: ComputeNode | null = null
  private storageNode: StorageBufferNode<'uint'> | null = null
  private usedUniforms = new Set<string>()

  private readonly slots: [ReadbackSlot, ReadbackSlot] = [
    { buffer: new ReadbackBuffer(256), capacity: 256, busy: false },
    { buffer: new ReadbackBuffer(256), capacity: 256, busy: false },
  ]
  private nextSeq = 0
  private appliedSeq = 0

  constructor(ctx: GPUContext, store: UniformStore, onCatchup: () => void) {
    this.ctx = ctx
    this.store = store
    this.onCatchup = onCatchup
  }

  private ensureSlotCapacity(slot: ReadbackSlot, requiredBytes: number): void {
    if (slot.capacity >= requiredBytes) return
    slot.buffer.dispose()
    const nextCap = alignCapacity(requiredBytes)
    slot.buffer = new ReadbackBuffer(nextCap)
    slot.capacity = nextCap
  }

  private ensureKernel(
    index: GraphIndex,
    items: ReadoutItem[],
    totalWords: number,
    key: string,
    materialDefs?: MaterialDefinitions,
    activeAggregate?: AggregateNodeDef | null,
  ): void {
    if (key === this.kernelKey && this.computeNode && this.storageNode) return

    this.releaseKernelResources()
    const uniforms = new Set<string>()
    const out = instancedArray(totalWords, 'uint')
    const compute = Fn(() => {
      for (const item of items) {
        const value = buildExpression(
          index,
          item.nodeId,
          this.store,
          vec2(0.5, 0.5),
          this.store.seconds,
          uniforms,
          item.output,
          'compute',
          undefined,
          undefined,
          undefined,
          materialDefs,
          activeAggregate,
        )
        encodeValue(out, item.offset, value, item.type)
      }
    })().compute(1)

    this.kernelKey = key
    this.storageNode = out
    this.computeNode = compute
    this.usedUniforms = uniforms
  }

  private scheduleAsyncKernelCompile(
    index: GraphIndex,
    items: ReadoutItem[],
    totalWords: number,
    key: string,
    materialDefs?: MaterialDefinitions,
    activeAggregate?: AggregateNodeDef | null,
  ): void {
    if (this.compilingKernelKey === key || this.failedKernelKey === key) return
    if (this.compileTimer) {
      window.clearTimeout(this.compileTimer)
      this.compileTimer = 0
    }
    this.compilingKernelKey = key
    const snapshot = items.slice()
    const epoch = this.ctx.epoch

    this.compileTimer = window.setTimeout(() => {
      this.compileTimer = 0
      const renderer = this.ctx.renderer
      if (!renderer || this.ctx.status.value !== 'ready' || this.ctx.epoch !== epoch || this.compilingKernelKey !== key) {
        return
      }
      this.ensureKernel(index, snapshot, totalWords, key, materialDefs, activeAggregate)
      const node = this.computeNode
      if (!node) {
        this.compilingKernelKey = ''
        return
      }
      void renderer
        .compileComputeAsync(node)
        .then(() => {
          if (this.ctx.epoch !== epoch || this.kernelKey !== key) return
          this.compiledKernelKey = key
          this.compilingKernelKey = ''
          this.failedKernelKey = ''
          this.needsCatchup = true
          if (this.ctx.status.value === 'ready') {
            this.onCatchup()
          }
        })
        .catch(() => {
          if (this.ctx.epoch !== epoch) return
          if (this.compilingKernelKey === key) {
            this.compilingKernelKey = ''
            this.failedKernelKey = key
          }
        })
    }, 0)
  }

  /** 使用上层预计算的读数结构键 `kernelKey` 派发一次读数计算并异步解码回读结果（避免动画节拍重复构建子图键）。 */
  dispatch(
    index: GraphIndex,
    items: ReadoutItem[],
    totalWords: number,
    kernelKey: string,
    materialDefs?: MaterialDefinitions,
    activeAggregate?: AggregateNodeDef | null,
  ): void {
    if (items.length === 0 || totalWords === 0) {
      this.needsCatchup = false
      if (Object.keys(this.values.value).length > 0) this.values.value = {}
      if (Object.keys(this.portValues.value).length > 0) this.portValues.value = {}
      return
    }
    const renderer = this.ctx.renderer
    if (!renderer || this.ctx.status.value !== 'ready') return

    if (kernelKey !== this.compiledKernelKey || !this.computeNode || !this.storageNode) {
      this.scheduleAsyncKernelCompile(index, items, totalWords, kernelKey, materialDefs, activeAggregate)
      return
    }

    const slot = this.slots.find(s => !s.busy)
    if (!slot) {
      this.needsCatchup = true
      return
    }

    this.needsCatchup = false
    const byteLength = totalWords * 4
    this.ensureSlotCapacity(slot, byteLength)

    const snapshot = items.slice()
    const snapshotWords = totalWords
    const seq = ++this.nextSeq
    const epoch = this.ctx.epoch
    const bufferRef = slot.buffer
    slot.busy = true

    try {
      renderer.compute(this.computeNode)
    } catch {
      slot.busy = false
      return
    }

    void renderer
      .getArrayBufferAsync(this.storageNode.value, bufferRef, 0, byteLength)
      .then(() => {
        if (this.ctx.epoch !== epoch || seq <= this.appliedSeq || !bufferRef.buffer) return
        this.appliedSeq = seq
        const f32 = new Float32Array(bufferRef.buffer, 0, snapshotWords)
        const i32 = new Int32Array(bufferRef.buffer, 0, snapshotWords)
        const u32 = new Uint32Array(bufferRef.buffer, 0, snapshotWords)
        const nextValues: Record<string, string> = {}
        const nextPortValues: Record<string, PortReadout> = {}
        for (const item of snapshot) {
          const family = laneType(item.type)
          const lanes = new Array<number>(item.words)
          for (let k = 0; k < item.words; k++) {
            const pos = item.offset + k
            if (family === 'bool') lanes[k] = u32[pos] !== 0 ? 1 : 0
            else if (family === 'int') lanes[k] = i32[pos]!
            else if (family === 'uint') lanes[k] = u32[pos]!
            else lanes[k] = f32[pos]!
          }
          nextPortValues[item.key] = { type: item.type, lanes }
          if (item.forNodeReadout) {
            nextValues[item.nodeId] = formatTypedScalar(lanes[0]!, family)
          }
        }
        this.values.value = nextValues
        this.portValues.value = nextPortValues
      })
      .catch(() => {
        /* 设备重置期间的挂起回读安全丢弃 */
      })
      .finally(() => {
        if (bufferRef.buffer !== null) {
          try {
            bufferRef.release()
          } catch {
            /* 已销毁缓冲区无需重复释放 */
          }
        }
        if (slot.buffer === bufferRef) {
          slot.busy = false
        }
        if (this.needsCatchup && this.ctx.status.value === 'ready') {
          this.onCatchup()
        }
      })
  }

  private releaseKernelResources(): void {
    if (this.computeNode) {
      this.computeNode.dispose()
      this.computeNode = null
    }
    if (this.storageNode) {
      this.storageNode.value.dispose()
      this.storageNode = null
    }
    if (this.usedUniforms.size > 0) {
      this.store.release(this.usedUniforms)
      this.usedUniforms = new Set()
    }
    this.kernelKey = ''
    this.compiledKernelKey = ''
  }

  private releaseKernel(): void {
    if (this.compileTimer) {
      window.clearTimeout(this.compileTimer)
      this.compileTimer = 0
    }
    this.compilingKernelKey = ''
    this.failedKernelKey = ''
    this.releaseKernelResources()
  }

  /** 设备丢失重建时重置内核与双缓冲槽位。 */
  reset(): void {
    this.releaseKernel()
    this.needsCatchup = false
    for (const slot of this.slots) {
      try {
        slot.buffer.dispose()
      } catch {
        /* 忽略旧设备关联缓冲区的销毁异常 */
      }
      slot.buffer = new ReadbackBuffer(slot.capacity)
      slot.busy = false
    }
  }

  /** 销毁内核与所有回读缓冲区。 */
  dispose(): void {
    this.releaseKernel()
    for (const slot of this.slots) {
      try {
        slot.buffer.dispose()
      } catch {
        /* 忽略销毁异常 */
      }
    }
  }
}
