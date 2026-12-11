/**
 * 统一 GPU 帧调度与渲染编排服务。
 * 组合设备上下文、共享 Uniform 仓库、异步程序缓存、表面注册表与数值读数内核，
 * 仅在存在脏表面或待派发读数时挂载 `requestAnimationFrame`，空闲时零开销。
 */

import { shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import {
  affectedDescendants,
  indexResolvedGraph,
  subgraphKey,
  usesTimeFromIndex,
  type Graph,
  type GraphIndex,
} from '../graph'
import { GPUContext, type PreviewMode } from './GPUContext'
import { makeSurfaceMaterial } from './MaterialFactory'
import { ProgramCache, type CompiledProgram } from './ProgramCache'
import { ReadoutKernel } from './ReadoutKernel'
import { emptyReadoutPlan, planGraphReadouts, type GraphReadoutPlan } from './ReadoutPlanner'
import { SurfaceRegistry } from './SurfaceRegistry'
import { exportGraphPNG, renderGraphBlob } from './TextureExporter'
import { UniformStore } from './UniformStore'

/** 判断两个节点 ID 集合内容是否一致。 */
function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) {
    if (!b.has(id)) return false
  }
  return true
}

/** 工作室全局 GPU 渲染与回读调度服务。 */
export class GPUService {
  readonly ctx = new GPUContext()
  readonly store = new UniformStore()
  readonly programs: ProgramCache
  readonly readoutKernel: ReadoutKernel
  private readonly surfaces: SurfaceRegistry

  /** 需要展示标量读数的节点 ID 集合。 */
  readonly readoutNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 输出随采样坐标（UV）逐像素变化的空间节点 ID 集合。 */
  readonly spatialNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 首次编译尚未产出首帧的缩略图节点 ID 集合（透传自表面注册表）。 */
  readonly compilingNodes: Ref<ReadonlySet<string>>

  private graph: Graph = { nodes: [], edges: [] }
  private index: GraphIndex = { nodes: new Map(), incoming: new Map(), outgoing: new Map() }
  private readoutPlan: GraphReadoutPlan = emptyReadoutPlan()
  private lastReadoutKey = ''

  private selectedId = ''
  private seconds = 0
  private storeNeedsSync = false
  private readoutsDirty = false
  private rafId = 0
  private disposed = false

  constructor() {
    this.surfaces = new SurfaceRegistry(this.ctx)
    this.compilingNodes = this.surfaces.compilingNodes
    this.programs = new ProgramCache(this.ctx, this.store, fullKey => this.handleProgramReady(fullKey))
    this.readoutKernel = new ReadoutKernel(this.ctx, this.store, () => this.wake())

    this.ctx.onRecovered(() => {
      this.programs.clear()
      this.store.clear()
      this.readoutKernel.reset()
      this.surfaces.reattachAll()
      this.lastReadoutKey = ''
      this.storeNeedsSync = true
      this.readoutsDirty = true
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    })

    watch(this.ctx.status, status => {
      if (status === 'ready') this.wake()
    })
  }

  /** 初始化底层 WebGPU 设备并唤醒首帧渲染。 */
  async init(): Promise<void> {
    await this.ctx.init()
    this.wake()
  }

  private outputNode() {
    return this.graph.nodes.find(n => n.kind === 'output')
  }

  private mainProgramKey(): string {
    const out = this.outputNode()
    return 'main:' + (out ? subgraphKey(this.index, out.id) : 'empty')
  }

  private thumbProgramKey(nodeId: string): string {
    return 'thumb:' + subgraphKey(this.index, nodeId)
  }

  /** 根据发生参数变动的节点集合，沿着有向边向下游传播脏标记。 */
  private markAffectedDirty(changedNodes: ReadonlySet<string>): boolean {
    if (changedNodes.size === 0) return false
    const affected = affectedDescendants(this.index, changedNodes)
    let shouldWake = this.surfaces.markAffectedDirty(affected, this.outputNode()?.id)
    if (this.readoutPlan.items.some(it => affected.has(it.nodeId))) {
      this.readoutsDirty = true
      shouldWake = true
    }
    return shouldWake
  }

  /** 提交最新的已求解节点图，刷新索引、读数计划与各表面程序键。 */
  setGraph(resolved: Graph): void {
    this.graph = resolved
    this.index = indexResolvedGraph(resolved)
    this.readoutPlan = planGraphReadouts(resolved, this.index)

    if (!sameIdSet(this.readoutPlan.readoutNodeIds, this.readoutNodes.value)) {
      this.readoutNodes.value = this.readoutPlan.readoutNodeIds
    }
    if (!sameIdSet(this.readoutPlan.spatialNodes, this.spatialNodes.value)) {
      this.spatialNodes.value = this.readoutPlan.spatialNodes
    }

    const out = this.outputNode()
    const mainAnimated = out ? usesTimeFromIndex(this.index, out.id) : false
    this.surfaces.updateProgramKeys(
      this.mainProgramKey(),
      mainAnimated,
      nodeId => this.thumbProgramKey(nodeId),
      nodeId => this.readoutPlan.nodes.get(nodeId)?.animated ?? false,
    )

    const nextReadoutKey = JSON.stringify(
      this.readoutPlan.items.map(it => [it.key, it.type, subgraphKey(this.index, it.nodeId)]),
    )
    if (nextReadoutKey !== this.lastReadoutKey) {
      this.readoutsDirty = true
      this.lastReadoutKey = nextReadoutKey
    }

    const changedParams = this.store.sync(resolved, this.index.nodes)
    this.markAffectedDirty(changedParams)

    this.surfaces.syncCompilingSet(this.programs)
    this.wake()
  }

  /** 节点属性修改时仅同步共享 uniform，并按受影响的下游表面按需唤醒渲染。 */
  syncParams(resolved?: Graph): void {
    if (resolved && resolved !== this.graph) {
      this.setGraph(resolved)
      return
    }
    const changed = this.store.sync(this.graph, this.index.nodes)
    if (this.markAffectedDirty(changed)) this.wake()
  }

  /** 更新全局动画时间，仅唤醒依赖时间的表面与读数。 */
  setSeconds(seconds: number): void {
    if (Object.is(this.seconds, seconds)) return
    this.seconds = seconds
    let anyDirty = this.surfaces.markAnimatedDirty()
    if (this.readoutPlan.hasAnimatedReadout) {
      this.readoutsDirty = true
      anyDirty = true
    }
    if (anyDirty) this.wake()
  }

  /** 更新当前选中节点，用于提高该节点缩略图的预编译与绘制优先级。 */
  setSelected(nodeId: string): void {
    if (this.selectedId === nodeId) return
    this.selectedId = nodeId
    const surface = this.surfaces.getThumbnail(nodeId)
    if (surface && surface.visible && surface.dirty) {
      this.wake()
    }
  }

  /** 挂载材质主预览画布。 */
  attachMain(canvas: HTMLCanvasElement, width: number, height: number, mode: PreviewMode, yaw: number): void {
    const out = this.outputNode()
    const animated = out ? usesTimeFromIndex(this.index, out.id) : false
    if (this.surfaces.attachMain(canvas, width, height, mode, yaw, this.mainProgramKey(), animated)) {
      this.wake()
    }
  }

  /** 更新主预览画布尺寸、平面/球体模式或球体旋转角。 */
  configureMain(width: number, height: number, mode: PreviewMode, yaw: number): void {
    if (this.surfaces.configureMain(width, height, mode, yaw)) {
      this.wake()
    }
  }

  /** 卸载材质主预览画布。 */
  detachMain(canvas?: HTMLCanvasElement): void {
    this.surfaces.detachMain(canvas)
  }

  /** 挂载节点缩略图画布。 */
  attachThumbnail(nodeId: string, canvas: HTMLCanvasElement, pixelSize: number, visible: boolean): void {
    const animated = this.readoutPlan.nodes.get(nodeId)?.animated ?? false
    const shouldWake = this.surfaces.attachThumbnail(
      nodeId,
      canvas,
      pixelSize,
      visible,
      this.thumbProgramKey(nodeId),
      animated,
      this.programs,
    )
    if (shouldWake) this.wake()
  }

  /** 更新节点缩略图分辨率与视口可见性。 */
  updateThumbnailState(nodeId: string, pixelSize: number, visible: boolean): void {
    if (this.surfaces.updateThumbnailState(nodeId, pixelSize, visible, this.programs)) {
      this.wake()
    }
  }

  /** 卸载节点缩略图画布。 */
  detachThumbnail(nodeId: string, canvas?: HTMLCanvasElement): void {
    this.surfaces.detachThumbnail(nodeId, this.programs, canvas)
  }

  /** 导出当前节点图结果为 PNG 文件下载。 */
  async exportPNG(size: number, seconds: number, filename: string): Promise<void> {
    await exportGraphPNG(this.ctx, this.store, this.graph, size, seconds, filename)
  }

  /** 将当前或指定节点图离屏渲染为 PNG `Blob`。 */
  async renderBlob(width: number, height: number, seconds = 0, graphOverride?: Graph): Promise<Blob> {
    return renderGraphBlob(this.ctx, this.store, graphOverride ?? this.graph, width, height, seconds)
  }

  private handleProgramReady(fullKey: string): void {
    this.storeNeedsSync = true
    const matched = this.surfaces.markProgramReady(fullKey)
    this.surfaces.syncCompilingSet(this.programs)
    if (matched) this.wake()
  }

  private buildMainProgram(index: GraphIndex, outId: string | undefined, fullKey: string): CompiledProgram {
    const out = outId ? index.nodes.get(outId) : undefined
    const uniforms = new Set<string>()
    const { material, sphere } = makeSurfaceMaterial(index, out, this.store, uniforms, { sphere: true })
    return { fullKey, material, sphere, uniforms }
  }

  private buildThumbProgram(index: GraphIndex, nodeId: string, fullKey: string): CompiledProgram {
    const node = index.nodes.get(nodeId)
    const uniforms = new Set<string>()
    const { material, sphere } = makeSurfaceMaterial(index, node, this.store, uniforms, { sphere: false })
    return { fullKey, material, sphere, uniforms }
  }

  /** 按需注册单次动画帧回调（不空转）。 */
  private wake(): void {
    if (this.disposed || this.rafId || this.ctx.status.value !== 'ready') return
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = 0
      this.tick()
    })
  }

  /** 单帧调度：按 主预览(0) → 选中缩略图(1) → 可见缩略图(2) → 数值读数 的顺序执行绘制与预编译。 */
  private tick(): void {
    if (this.disposed || this.ctx.status.value !== 'ready') return

    if (this.storeNeedsSync) {
      this.storeNeedsSync = false
      this.markAffectedDirty(this.store.sync(this.graph, this.index.nodes))
    }
    this.store.seconds.value = this.seconds

    const snapshotIndex = this.index
    const outId = this.outputNode()?.id
    let compilingChanged = false

    // 1. 主预览（最高优先级 0）
    const main = this.surfaces.main
    if (main && (main.dirty || main.activeProgramKey !== main.programKey)) {
      const mainKey = main.programKey
      const ready = this.programs.request(mainKey, 0, () => this.buildMainProgram(snapshotIndex, outId, mainKey))
      if (ready) {
        this.markAffectedDirty(this.store.sync(this.graph, this.index.nodes))
        if (ready.sphere) ready.sphere.value = main.mode === 'sphere' ? 1 : 0
        this.ctx.drawSurface(main.target, main.width, main.height, ready.material, main.mode, main.yaw)
        main.activeProgramKey = mainKey
        main.dirty = false
      }
    }

    // 2. 缩略图按优先级绘制：选中节点 (1) > 其他可见节点 (2)
    const visibleThumbs = this.surfaces.collectDirtyVisibleThumbnails(this.selectedId)
    for (const surface of visibleThumbs) {
      const priority = surface.nodeId === this.selectedId ? 1 : 2
      const key = surface.programKey
      const nodeId = surface.nodeId
      const ready = this.programs.request(key, priority, () => this.buildThumbProgram(snapshotIndex, nodeId, key))
      if (ready) {
        const firstFrame = surface.activeProgramKey === ''
        this.ctx.drawSurface(surface.target, surface.pixelSize, surface.pixelSize, ready.material, 'plane', 0)
        surface.activeProgramKey = key
        surface.dirty = false
        if (firstFrame) compilingChanged = true
      } else if (surface.activeProgramKey === '') {
        compilingChanged = true
      }
    }

    if (compilingChanged) this.surfaces.syncCompilingSet(this.programs)

    // 3. 派发数值读数计算
    if (this.readoutsDirty || this.readoutKernel.needsCatchup) {
      this.readoutsDirty = false
      this.readoutKernel.dispatch(this.index, this.readoutPlan.items, this.readoutPlan.totalWords)
    }
  }

  /** 彻底销毁渲染服务及其所有 GPU 资源。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.surfaces.disposeAll()
    this.programs.clear()
    this.readoutKernel.dispose()
    this.store.clear()
    await this.ctx.dispose()
  }
}

/** Vue 依赖注入键，用于在根组件与子组件之间共享 `GPUService`。 */
export const gpuServiceKey: InjectionKey<GPUService> = Symbol('StarryGPUService')
