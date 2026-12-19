/**
 * 案例库着色器程序池。
 * 为每个预设案例维护独立隔离的 `UniformStore`、内置贴图仓库与已编译 `NodeMaterial`（支持附带自定义聚合节点子图），
 * 并串行异步预编译可见案例的 WGSL 管线，避免并发争抢全局 `GPUContext` 的共享编译场景。
 */

import { shallowRef, type Ref } from 'vue'
import type { NodeMaterial, UniformNode } from 'three/webgpu'
import {
  indexResolvedGraph,
  isMaterialOutputKind,
  resolveGraph,
  usesTimeFromIndex,
  withScopedAggregates,
} from '../graph'
import { showcaseDocument, showcaseInfo, type ShowcaseId } from '../showcase'
import type { GPUContext } from './GPUContext'
import { makeSurfaceMaterial } from './MaterialFactory'
import { TextureAssetStore } from './TextureAssetStore'
import { UniformStore } from './UniformStore'

/** 单个案例库预设的已编译着色器程序。 */
export interface CompiledShowcaseProgram {
  readonly caseId: ShowcaseId
  readonly store: UniformStore
  readonly material: NodeMaterial
  readonly sphere: UniformNode<'float', number> | null
  readonly pbrScene: boolean
  /** 是否在网格卡片平面视图下自动切换为 3D 球体展示受光材质。 */
  readonly prefer3DCard: boolean
  readonly animated: boolean
}

const LIT_MATERIAL_KINDS = new Set([
  'standardMaterial',
  'physicalMaterial',
  'phongMaterial',
  'lambertMaterial',
  'toonMaterial',
])

/** 案例库串行编译池与就绪/失败状态管理器。 */
export class ShowcaseProgramPool {
  /** 已完成编译并可直接绘制的案例 ID 集合。 */
  readonly readyIds: Ref<ReadonlySet<ShowcaseId>> = shallowRef(new Set())
  /** 编译失败的案例 ID 集合。 */
  readonly failedIds: Ref<ReadonlySet<ShowcaseId>> = shallowRef(new Set())

  private readonly ctx: GPUContext
  private readonly assets = new TextureAssetStore(() => {})
  private readonly programs = new Map<ShowcaseId, CompiledShowcaseProgram>()
  private readonly compiling = new Set<ShowcaseId>()
  private readonly failed = new Set<ShowcaseId>()
  private readonly pickNextCase: () => ShowcaseId | undefined
  private readonly onProgramReady: (caseId: ShowcaseId) => void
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

  /** 读取已编译好的案例程序。 */
  get(caseId: ShowcaseId): CompiledShowcaseProgram | undefined {
    return this.programs.get(caseId)
  }

  /** 判断案例是否已成功编译或已标记失败（无需重复排队）。 */
  isSettled(caseId: ShowcaseId): boolean {
    return this.programs.has(caseId) || this.failed.has(caseId)
  }

  /** 串行拉取下一个待编译的最高优先级案例并启动异步管线预编译。 */
  pump(): void {
    if (this.disposed || this.ctx.status.value !== 'ready' || this.compiling.size > 0) return
    const nextId = this.pickNextCase()
    if (!nextId) return

    const startEpoch = this.ctx.epoch
    this.compiling.add(nextId)
    void this.compileCase(nextId, startEpoch)
  }

  /** 构建并异步预编译单个案例的材质与隔离 uniform 仓库。 */
  private async compileCase(caseId: ShowcaseId, startEpoch: number): Promise<void> {
    let built: CompiledShowcaseProgram | undefined
    try {
      const payload = showcaseDocument(caseId)
      const aggregates = payload.aggregates ?? []
      const info = showcaseInfo(caseId)

      built = withScopedAggregates(aggregates, () => {
        const resolved = resolveGraph(payload.graph) ?? payload.graph
        const index = indexResolvedGraph(resolved)
        const out = resolved.nodes.find(n => isMaterialOutputKind(n.kind))
        const store = new UniformStore()
        const used = new Set<string>()
        const { material, sphere, pbrScene } = makeSurfaceMaterial(index, out, store, used, {
          sphere: true,
          assets: this.assets,
          envSampler: this.ctx.samplePmrem,
        })
        store.sync(resolved, index.nodes)
        const vertOut = resolved.nodes.find(n => n.kind === 'vertexOutput')
        const animated =
          (out ? usesTimeFromIndex(index, out.id) : false) ||
          (vertOut ? usesTimeFromIndex(index, vertOut.id) : false)
        const hasLitMaterial = resolved.nodes.some(n => LIT_MATERIAL_KINDS.has(n.kind))
        const prefer3DCard = info.category === 'pbr' || hasLitMaterial
        return { caseId, store, material, sphere, pbrScene, prefer3DCard, animated }
      })

      await this.ctx.compileMaterial(built.material, built.pbrScene)

      if (this.disposed || this.ctx.epoch !== startEpoch || this.programs.has(caseId)) {
        built.material.dispose()
        built.store.clear()
        return
      }
      this.programs.set(caseId, built)
      built = undefined
      this.syncState()
      this.onProgramReady(caseId)
    } catch {
      if (built) {
        built.material.dispose()
        built.store.clear()
      }
      if (!this.disposed && this.ctx.epoch === startEpoch) {
        this.failed.add(caseId)
        this.syncState()
      }
    } finally {
      this.compiling.delete(caseId)
      this.pump()
    }
  }

  private syncState(): void {
    this.readyIds.value = new Set(this.programs.keys())
    this.failedIds.value = new Set(this.failed)
  }

  /** 清空所有已编译程序及失败记录（用于设备重建或释放）。 */
  reset(): void {
    this.compiling.clear()
    this.failed.clear()
    this.assets.markAllNeedsUpdate()
    for (const program of this.programs.values()) {
      program.material.dispose()
      program.store.clear()
    }
    this.programs.clear()
    this.syncState()
  }

  /** 标记池已销毁并释放全部材质资源。 */
  dispose(): void {
    this.disposed = true
    this.reset()
    this.assets.dispose()
  }
}
