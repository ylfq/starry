/**
 * 案例库着色器程序池。
 * 为每个预设案例维护独立隔离的 `UniformStore`、内置贴图仓库与已编译 `NodeMaterial`（支持附带自定义聚合节点子图），
 * 并串行异步预编译可见案例的 WGSL 管线，避免并发争抢全局 `GPUContext` 的共享编译场景。
 */

import { shallowRef, type Ref } from 'vue'
import type { NodeMaterial, UniformNode } from 'three/webgpu'
import {
  indexResolvedGraph,
  isOutputKind,
  resolveGraph,
  usesTimeFromIndex,
  withScopedAggregates,
} from '../../graph'
import { showcaseDocument, type ShowcaseId } from '../../showcase'
import { TextureAssetStore } from '../assets/TextureAssetStore'
import type { GPUContext } from '../core/GPUContext'
import { UniformStore } from '../core/UniformStore'
import { makeSurfaceMaterial } from '../shading/MaterialFactory'
import { DEFAULT_TONE_MAPPING, type ToneMappingMode } from '../types'

/** 单个案例库预设的已编译着色器程序。 */
export interface CompiledShowcaseProgram {
  readonly caseId: ShowcaseId
  readonly store: UniformStore
  readonly material: NodeMaterial
  readonly sphere: UniformNode<'float', number> | null
  readonly pbrScene: boolean
  readonly toneMapping: ToneMappingMode
  readonly animated: boolean
}

/** 案例库串行编译池与就绪/失败状态管理器。 */
export class ShowcaseProgramPool {
  readonly readyIds: Ref<ReadonlySet<ShowcaseId>> = shallowRef(new Set())
  readonly failedIds: Ref<ReadonlySet<ShowcaseId>> = shallowRef(new Set())

  private readonly ctx: GPUContext
  private readonly assets = new TextureAssetStore(() => {})
  private readonly programs = new Map<ShowcaseId, CompiledShowcaseProgram>()
  private readonly compiling = new Set<ShowcaseId>()
  private readonly failed = new Set<ShowcaseId>()
  private readonly pickNextCase: () => ShowcaseId | undefined
  private readonly onProgramReady: (caseId: ShowcaseId) => void
  private targetToneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING
  private disposed = false

  constructor(
    ctx: GPUContext,
    pickNextCase: () => ShowcaseId | undefined,
    onProgramReady: (caseId: ShowcaseId) => void,
  ) {
    this.ctx = ctx
    this.pickNextCase = pickNextCase
    this.onProgramReady = onProgramReady
  }

  setToneMapping(mode: ToneMappingMode): void {
    if (this.targetToneMapping === mode) return
    this.targetToneMapping = mode
    this.failed.clear()
    this.syncState()
    this.pump()
  }

  get(caseId: ShowcaseId): CompiledShowcaseProgram | undefined {
    return this.programs.get(caseId)
  }

  isSettled(caseId: ShowcaseId): boolean {
    if (this.failed.has(caseId)) return true
    const hit = this.programs.get(caseId)
    return Boolean(hit && hit.toneMapping === this.targetToneMapping)
  }

  pump(): void {
    if (this.disposed || this.ctx.status.value !== 'ready' || this.compiling.size > 0) return
    const nextId = this.pickNextCase()
    if (!nextId) return

    const startEpoch = this.ctx.epoch
    const tm = this.targetToneMapping
    this.compiling.add(nextId)
    void this.compileCase(nextId, startEpoch, tm)
  }

  private async compileCase(
    caseId: ShowcaseId,
    startEpoch: number,
    toneMapping: ToneMappingMode,
  ): Promise<void> {
    let built: CompiledShowcaseProgram | undefined
    try {
      const payload = showcaseDocument(caseId)
      const aggregates = payload.aggregates ?? []

      built = withScopedAggregates(aggregates, () => {
        const resolved = resolveGraph(payload.graph) ?? payload.graph
        const index = indexResolvedGraph(resolved)
        const out = resolved.nodes.find(n => isOutputKind(n.kind))
        const store = new UniformStore()
        const used = new Set<string>()
        const { material, sphere, pbrScene } = makeSurfaceMaterial(index, out, store, used, {
          sphere: true,
          assets: this.assets,
          envSampler: this.ctx.samplePmrem,
          toneMapping,
        })
        store.sync(resolved, index.nodes)
        const vertOut = resolved.nodes.find(n => n.kind === 'vertexOutput')
        const animated =
          (out ? usesTimeFromIndex(index, out.id) : false) ||
          (vertOut ? usesTimeFromIndex(index, vertOut.id) : false)
        return { caseId, store, material, sphere, pbrScene, toneMapping, animated }
      })

      await this.ctx.compileMaterial(built.material, built.pbrScene, toneMapping)

      if (this.disposed || this.ctx.epoch !== startEpoch || this.targetToneMapping !== toneMapping) {
        built.material.dispose()
        built.store.clear()
        return
      }
      const prev = this.programs.get(caseId)
      this.programs.set(caseId, built)
      built = undefined
      if (prev) {
        prev.material.dispose()
        prev.store.clear()
      }
      this.syncState()
      this.onProgramReady(caseId)
    } catch {
      if (built) {
        built.material.dispose()
        built.store.clear()
      }
      if (!this.disposed && this.ctx.epoch === startEpoch && this.targetToneMapping === toneMapping) {
        this.failed.add(caseId)
        this.syncState()
      }
    } finally {
      this.compiling.delete(caseId)
      if (!this.disposed && this.ctx.status.value === 'ready') {
        this.pump()
      }
    }
  }

  private syncState(): void {
    this.readyIds.value = new Set(this.programs.keys())
    this.failedIds.value = new Set(this.failed)
  }

  reset(): void {
    for (const p of this.programs.values()) {
      p.material.dispose()
      p.store.clear()
    }
    this.programs.clear()
    this.compiling.clear()
    this.failed.clear()
    this.assets.markAllNeedsUpdate()
    this.syncState()
  }

  dispose(): void {
    this.disposed = true
    this.reset()
    this.assets.dispose()
  }
}
