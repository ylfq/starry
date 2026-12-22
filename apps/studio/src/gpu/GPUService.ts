/**
 * 统一 GPU 帧调度与渲染编排服务。
 * 组合双场景设备上下文、共享 Uniform 仓库、贴图资产仓库、异步程序缓存、表面注册表与数值读数内核，
 * 仅在存在脏表面或待派发读数时挂载 `requestAnimationFrame`，空闲时零开销。
 */

import { ref, shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import {
  AGGREGATE_INPUT_KIND,
  AGGREGATE_OUTPUT_KIND,
  affectedDescendants,
  aggregateDefsStructuralStamp,
  cloneAggregateDef,
  cloneMaterialAttributeDef,
  cloneMaterialUniformDef,
  hasMaterialShaderAncestor,
  indexResolvedGraph,
  isMaterialShaderKind,
  isOutputKind,
  isVertexOutputKind,
  materialDefsStructuralStamp,
  resolveThumbShapeFromIndex,
  subgraphKey,
  usesTimeFromIndex,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type GraphIndex,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type OutputKind,
  type ThumbShape,
} from '../graph'
import { GPUContext, type PreviewChannel, type PreviewMode } from './GPUContext'
import { makeSurfaceMaterial, type BakeChannel } from './MaterialFactory'
import { ProgramCache, type CompiledProgram } from './ProgramCache'
import { ReadoutKernel } from './ReadoutKernel'
import { emptyReadoutPlan, planGraphReadouts, type GraphReadoutPlan } from './ReadoutPlanner'
import { SurfaceRegistry, type MainViewConfig } from './SurfaceRegistry'
import { TextureAssetStore, type TextureAssetRecord } from './TextureAssetStore'
import { exportGraphPNG, exportMrtArchiveZip, renderGraphBlob } from './TextureExporter'
import { UniformStore } from './UniformStore'

/** 判断两个节点 ID 集合内容是否一致。 */
function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const id of a) {
    if (!b.has(id)) return false
  }
  return true
}

/** 动画播放期间标量读数 GPU→CPU 回读最小时间间隔（10Hz，显著减少管线同步等待）。 */
const ANIMATED_READOUT_INTERVAL_MS = 100

/** 主预览单帧绘制的触发来源分类。 */
export type MainDrawReason = 'animation' | 'interactive' | 'static'

/** 主预览单帧渲染耗时与尺寸遥测数据（供自适应分辨率控制器消费）。 */
export interface MainFrameMetrics {
  readonly timestamp: number
  readonly cpuMs: number
  /** 请求 `requestAnimationFrame` 到实际进入渲染回调的调度等待时长（ms，不受稀疏输入间隔干扰）。 */
  readonly rafDelayMs: number
  /** 真实估算 GPU/CPU 渲染耗时；当上一帧 WebGPU 队列探针仍在等待完成时为 `null` 以避免低估。 */
  readonly workMs: number | null
  /** 仅在连续动画播放帧间有效；交互/静态按需重绘时恒为 `null`，避免把慢速拖动或滚轮间隔误判为卡顿。 */
  readonly intervalMs: number | null
  readonly reason: MainDrawReason
  readonly width: number
  readonly height: number
  readonly programSwitched: boolean
}

/** 工作室全局 GPU 渲染与回读调度服务。 */
export class GPUService {
  readonly ctx = new GPUContext()
  readonly store = new UniformStore()
  readonly assets: TextureAssetStore
  readonly programs: ProgramCache
  readonly readoutKernel: ReadoutKernel
  private readonly surfaces: SurfaceRegistry

  /** 需要展示标量读数的节点 ID 集合。 */
  readonly readoutNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 输出随采样坐标（UV 或三维几何）逐像素变化的空间节点 ID 集合。 */
  readonly spatialNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 首次编译尚未产出首帧的缩略图节点 ID 集合（透传自表面注册表）。 */
  readonly compilingNodes: Ref<ReadonlySet<string>>
  /** 当前主预览正在呈现的终点类型（`materialOutput` 常规材质输出、`mrtOutput` MRT 材质输出或 `aggregateOutput` 聚合运算输出）。 */
  readonly activeOutputKind: Ref<OutputKind | typeof AGGREGATE_OUTPUT_KIND> = ref('materialOutput')

  private graph: Graph = { nodes: [], edges: [] }
  private index: GraphIndex = { nodes: new Map(), incoming: new Map(), outgoing: new Map() }
  private materialDefs: { uniforms: MaterialUniformDef[]; attributes: MaterialAttributeDef[] } = {
    uniforms: [],
    attributes: [],
  }
  private materialDefsStamp = ''
  private aggregates: AggregateNodeDef[] = []
  private aggregatesStamp = ''
  private activeAggregateId: string | null = null
  private aggregateOutputPort = ''
  private readoutPlan: GraphReadoutPlan = emptyReadoutPlan()
  private lastReadoutKey = ''

  private preferredOutput: OutputKind = 'materialOutput'
  private previewChannel: PreviewChannel = 'target0'
  private envIntensity = 1
  private selectedId = ''
  private seconds = 0
  private storeNeedsSync = false
  private readoutsDirty = false
  private lastAnimatedReadoutMs = 0
  private mainDirtyFromAnimation = false
  private mainDirtyFromInteraction = false
  private lastAnimDrawMs = 0
  private wakeScheduledAt = 0
  private mainGpuProbeInFlight = false
  private readonly mainFrameListeners = new Set<(metrics: MainFrameMetrics) => void>()
  private rafId = 0
  private disposed = false

  constructor() {
    this.surfaces = new SurfaceRegistry(this.ctx)
    this.compilingNodes = this.surfaces.compilingNodes
    this.assets = new TextureAssetStore(() => {
      if (this.surfaces.markAllDirty()) this.wake()
    })
    this.programs = new ProgramCache(this.ctx, this.store, fullKey => this.handleProgramReady(fullKey), {
      onFailed: () => this.surfaces.syncCompilingSet(this.programs),
      getPinnedKeys: () => this.surfaces.collectActiveProgramKeys(),
    })
    this.readoutKernel = new ReadoutKernel(this.ctx, this.store, () => {
      this.storeNeedsSync = true
      this.wake()
    })

    this.ctx.onRecovered(() => {
      this.programs.clear()
      this.store.clear()
      this.assets.markAllNeedsUpdate()
      this.readoutKernel.reset()
      this.surfaces.reattachAll()
      this.lastReadoutKey = ''
      this.storeNeedsSync = true
      this.readoutsDirty = true
      this.mainDirtyFromAnimation = false
      this.mainDirtyFromInteraction = false
      this.lastAnimDrawMs = 0
      this.wakeScheduledAt = 0
      this.mainGpuProbeInFlight = false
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

  /** 读取当前处于独立编辑状态的聚合节点定义（着色器模式下返回 `null`）。 */
  private currentActiveAggregate(): AggregateNodeDef | null {
    if (!this.activeAggregateId) return null
    return this.aggregates.find(a => a.id === this.activeAggregateId) ?? null
  }

  /** 解析当前生效的终点节点（聚合模式下固定为 `aggregateOutput`，着色器模式下为 `materialOutput` 或 `mrtOutput`）。 */
  outputNode(): GNode | undefined {
    const aggOut = this.graph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND)
    if (aggOut) {
      if (this.activeOutputKind.value !== AGGREGATE_OUTPUT_KIND) {
        this.activeOutputKind.value = AGGREGATE_OUTPUT_KIND
      }
      return aggOut
    }
    const preferred = this.graph.nodes.find(n => n.kind === this.preferredOutput)
    const chosen =
      preferred ??
      this.graph.nodes.find(n => n.kind === 'mrtOutput') ??
      this.graph.nodes.find(n => n.kind === 'materialOutput') ??
      this.graph.nodes.find(n => isOutputKind(n.kind))
    const kind: OutputKind = chosen && isOutputKind(chosen.kind) ? chosen.kind : 'materialOutput'
    if (this.activeOutputKind.value !== kind) {
      this.activeOutputKind.value = kind
    }
    return chosen
  }

  /** 设置聚合节点编辑模式下主视窗预览的 `aggregateOutput` 目标端口键。 */
  setAggregateOutputPort(portKey: string): void {
    if (this.aggregateOutputPort === portKey) return
    this.aggregateOutputPort = portKey
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  /** 显式指定当画布同时存在多个独立终点节点时主视窗预览哪一个。 */
  setPreferredOutput(kind: OutputKind): void {
    if (this.preferredOutput === kind) return
    this.preferredOutput = kind
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  /** 切换 PBR 材质单通道诊断检视模式。 */
  setPreviewChannel(channel: PreviewChannel): void {
    if (this.previewChannel === channel) return
    this.previewChannel = channel
    if (this.refreshProgramKeys()) {
      this.wake()
    }
  }

  /** 更新场景环境贴图强度倍率（零着色器重编译，同步刷新主视窗与受环境光影响的材质节点缩略图）。 */
  setEnvIntensity(intensity: number): void {
    const clamped = Number.isFinite(intensity) ? Math.max(0, intensity) : 1
    if (Object.is(this.envIntensity, clamped)) return
    this.envIntensity = clamped

    let shouldWake = false
    if (this.surfaces.main) {
      this.surfaces.main.envIntensity = clamped
      this.surfaces.main.dirty = true
      this.mainDirtyFromInteraction = true
      shouldWake = true
    }

    const matSeeds = new Set<string>()
    for (const node of this.graph.nodes) {
      if (isMaterialShaderKind(node.kind)) matSeeds.add(node.id)
    }
    if (matSeeds.size > 0) {
      const affected = affectedDescendants(this.index, matSeeds)
      if (this.surfaces.markAffectedDirty(affected, this.outputNode()?.id)) {
        shouldWake = true
      }
    }
    if (shouldWake) this.wake()
  }

  /** 同步文档内嵌的用户自定义位图贴图资产表。 */
  setAssets(records: Readonly<Record<string, TextureAssetRecord>> | undefined): void {
    if (this.assets.syncAssets(records)) {
      if (this.surfaces.markAllDirty()) this.wake()
    }
  }

  /** 将材质级预定义 Uniform 最新值写入共享 `UniformStore`，并返回受影响的 `uniform` 节点 ID 集合。 */
  private syncMaterialUniformNodes(): Set<string> {
    const changedDefIds = this.store.syncMaterialUniforms(this.materialDefs.uniforms)
    const changedNodeIds = new Set<string>()
    if (changedDefIds.size === 0) return changedNodeIds
    for (const node of this.graph.nodes) {
      if (node.kind === 'uniform' && changedDefIds.has(String(node.params.refId ?? ''))) {
        changedNodeIds.add(node.id)
      }
    }
    return changedNodeIds
  }

  /**
   * 同步材质级预定义的 `Uniform` 与 `Attribute` 列表：
   * - `Uniform.value` 变化走 `UniformStore` 零着色器重编译实时热更新；
   * - 新增/删除定义或修改 `type` / `Attribute.name` 时刷新程序缓存键并触发后台预编译。
   */
  setMaterialDefs(
    uniforms: readonly MaterialUniformDef[] | undefined,
    attributes: readonly MaterialAttributeDef[] | undefined,
  ): void {
    this.materialDefs = {
      uniforms: (uniforms ?? []).map(cloneMaterialUniformDef),
      attributes: (attributes ?? []).map(cloneMaterialAttributeDef),
    }
    let shouldWake = this.markAffectedDirty(this.syncMaterialUniformNodes(), true)

    const nextStamp = materialDefsStructuralStamp(this.materialDefs)
    if (nextStamp !== this.materialDefsStamp) {
      this.materialDefsStamp = nextStamp
      if (this.refreshProgramKeys()) {
        this.surfaces.syncCompilingSet(this.programs)
        shouldWake = true
      }
      const nextReadoutKey = this.computeReadoutKey()
      if (nextReadoutKey !== this.lastReadoutKey) {
        this.readoutsDirty = true
        this.lastReadoutKey = nextReadoutKey
        shouldWake = true
      }
    }
    if (shouldWake) this.wake()
  }

  /** 同步正在直接编辑的自定义节点输入预览默认值到 `UniformStore`，返回受影响的 `aggregateInput` 节点 ID 集合。 */
  private syncAggregateNodes(): Set<string> {
    const changedNodeIds = new Set<string>()
    if (!this.store.syncAggregateInputs(this.currentActiveAggregate())) return changedNodeIds
    for (const node of this.graph.nodes) {
      if (node.kind === AGGREGATE_INPUT_KIND) changedNodeIds.add(node.id)
    }
    return changedNodeIds
  }

  /** 同步当前项目携带的全部自定义节点定义与当前激活编辑的自定义节点 ID。 */
  setAggregates(aggregates: readonly AggregateNodeDef[] | undefined, activeAggregateId: string | null): void {
    this.aggregates = (aggregates ?? []).map(cloneAggregateDef)
    const activeChanged = this.activeAggregateId !== activeAggregateId
    this.activeAggregateId = activeAggregateId
    let shouldWake = this.markAffectedDirty(this.syncAggregateNodes(), true)

    const nextStamp = `${activeAggregateId ?? ''}|${aggregateDefsStructuralStamp(this.aggregates, activeAggregateId)}`
    if (nextStamp !== this.aggregatesStamp || activeChanged) {
      this.aggregatesStamp = nextStamp
      this.readoutPlan = planGraphReadouts(this.graph, this.index, this.currentActiveAggregate())
      if (!sameIdSet(this.readoutPlan.readoutNodeIds, this.readoutNodes.value)) {
        this.readoutNodes.value = this.readoutPlan.readoutNodeIds
      }
      if (!sameIdSet(this.readoutPlan.spatialNodes, this.spatialNodes.value)) {
        this.spatialNodes.value = this.readoutPlan.spatialNodes
      }
      if (this.refreshProgramKeys()) {
        this.surfaces.syncCompilingSet(this.programs)
        shouldWake = true
      }
      const nextReadoutKey = this.computeReadoutKey()
      if (nextReadoutKey !== this.lastReadoutKey) {
        this.readoutsDirty = true
        this.lastReadoutKey = nextReadoutKey
        shouldWake = true
      }
    }
    if (shouldWake) this.wake()
  }

  private vertexOutputNode(): GNode | undefined {
    return this.graph.nodes.find(n => isVertexOutputKind(n.kind))
  }

  private isMainAnimated(): boolean {
    const out = this.outputNode()
    const vert = this.vertexOutputNode()
    return (
      (out ? usesTimeFromIndex(this.index, out.id) : false) ||
      (vert ? usesTimeFromIndex(this.index, vert.id) : false)
    )
  }

  private mainProgramKey(): string {
    const out = this.outputNode()
    if (!out) return 'main:empty'
    const ch =
      out.kind === 'mrtOutput'
        ? this.previewChannel
        : out.kind === AGGREGATE_OUTPUT_KIND
          ? `agg:${this.aggregateOutputPort || (this.currentActiveAggregate()?.outputs[0]?.key ?? '')}`
          : 'target0'
    const vert = this.vertexOutputNode()
    const vertKey = vert ? `:vert(${subgraphKey(this.index, vert.id)})` : ''
    const defsKey = this.materialDefsStamp ? `:defs(${this.materialDefsStamp})` : ''
    const aggKey = this.aggregatesStamp ? `:aggs(${this.aggregatesStamp})` : ''
    return `main:${out.kind}:${ch}:${subgraphKey(this.index, out.id)}${vertKey}${defsKey}${aggKey}`
  }

  private thumbProgramKey(nodeId: string): string {
    const shape = resolveThumbShapeFromIndex(this.index, nodeId)
    const defsKey = this.materialDefsStamp ? `:defs(${this.materialDefsStamp})` : ''
    const aggKey = this.aggregatesStamp ? `:aggs(${this.aggregatesStamp})` : ''
    return `thumb:${shape}:${subgraphKey(this.index, nodeId)}${defsKey}${aggKey}`
  }

  private computeReadoutKey(): string {
    return JSON.stringify([
      this.materialDefsStamp,
      this.aggregatesStamp,
      this.readoutPlan.items.map(it => [it.key, it.type, subgraphKey(this.index, it.nodeId)]),
    ])
  }

  private refreshProgramKeys(): boolean {
    return this.surfaces.updateProgramKeys(
      this.mainProgramKey(),
      this.isMainAnimated(),
      nodeId => this.thumbProgramKey(nodeId),
      nodeId => this.readoutPlan.nodes.get(nodeId)?.animated ?? false,
    )
  }

  /** 根据发生参数变动的节点集合，沿着有向边向下游传播脏标记。 */
  private markAffectedDirty(changedNodes: ReadonlySet<string>, interactive = false): boolean {
    if (changedNodes.size === 0) return false
    const affected = affectedDescendants(this.index, changedNodes)
    const outputId = this.outputNode()?.id
    let shouldWake = this.surfaces.markAffectedDirty(affected, outputId)
    const vertId = this.vertexOutputNode()?.id
    const hitMain = Boolean(
      this.surfaces.main && ((outputId && affected.has(outputId)) || (vertId && affected.has(vertId))),
    )
    if (this.surfaces.main && vertId && affected.has(vertId)) {
      this.surfaces.main.dirty = true
      shouldWake = true
    }
    if (interactive && hitMain) {
      this.mainDirtyFromInteraction = true
    }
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
    this.readoutPlan = planGraphReadouts(resolved, this.index, this.currentActiveAggregate())

    if (!sameIdSet(this.readoutPlan.readoutNodeIds, this.readoutNodes.value)) {
      this.readoutNodes.value = this.readoutPlan.readoutNodeIds
    }
    if (!sameIdSet(this.readoutPlan.spatialNodes, this.spatialNodes.value)) {
      this.spatialNodes.value = this.readoutPlan.spatialNodes
    }

    this.refreshProgramKeys()

    const nextReadoutKey = this.computeReadoutKey()
    if (nextReadoutKey !== this.lastReadoutKey) {
      this.readoutsDirty = true
      this.lastReadoutKey = nextReadoutKey
    }

    const changedParams = this.store.sync(resolved, this.index.nodes)
    for (const id of this.syncMaterialUniformNodes()) changedParams.add(id)
    for (const id of this.syncAggregateNodes()) changedParams.add(id)
    this.markAffectedDirty(changedParams)

    this.surfaces.syncCompilingSet(this.programs)
    this.wake()
  }

  /** 节点属性修改时同步共享 uniform，并检测编译期配置参数变动以按需刷新着色器程序键。 */
  syncParams(resolved?: Graph): void {
    if (resolved && resolved !== this.graph) {
      this.setGraph(resolved)
      return
    }
    let shouldWake = this.refreshProgramKeys()
    const changed = this.store.sync(this.graph, this.index.nodes)
    if (this.markAffectedDirty(changed, true)) shouldWake = true
    if (shouldWake) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  /** 更新全局动画时间，仅唤醒依赖时间的表面；连续播放时对标量回读执行 10Hz 节流，拖拽跳转则立即刷新。 */
  setSeconds(seconds: number): void {
    if (Object.is(this.seconds, seconds)) return
    const delta = Math.abs(seconds - this.seconds)
    this.seconds = seconds
    let anyDirty = this.surfaces.markAnimatedDirty()
    if (this.surfaces.main?.animated) {
      this.mainDirtyFromAnimation = true
    }
    if (this.readoutPlan.hasAnimatedReadout) {
      const now = performance.now()
      const isJump = delta >= 0.25 || seconds === 0
      if (isJump || now - this.lastAnimatedReadoutMs >= ANIMATED_READOUT_INTERVAL_MS) {
        this.readoutsDirty = true
        this.lastAnimatedReadoutMs = now
        anyDirty = true
      }
    }
    if (anyDirty) this.wake()
  }

  /** 更新当前选中节点：提高该节点缩略图编译优先级，并在选中独立终点节点时切换当前主预览目标。 */
  setSelected(nodeId: string): void {
    if (this.selectedId === nodeId) return
    this.selectedId = nodeId

    const selectedNode = this.index.nodes.get(nodeId)
    if (selectedNode && isOutputKind(selectedNode.kind) && this.preferredOutput !== selectedNode.kind) {
      this.preferredOutput = selectedNode.kind
      if (this.refreshProgramKeys()) {
        this.wake()
        return
      }
    }

    const surface = this.surfaces.getThumbnail(nodeId)
    if (surface && surface.visible && surface.dirty) {
      this.wake()
    }
  }

  /** 订阅主预览帧渲染耗时与尺寸遥测回调（返回取消订阅函数）。 */
  onMainFrame(listener: (metrics: MainFrameMetrics) => void): () => void {
    this.mainFrameListeners.add(listener)
    return () => {
      this.mainFrameListeners.delete(listener)
    }
  }

  private emitMainFrameMetrics(metrics: MainFrameMetrics): void {
    for (const listener of this.mainFrameListeners) {
      listener(metrics)
    }
  }

  /** 挂载材质主预览画布。 */
  attachMain(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    mode: PreviewMode,
    yaw: number,
    view?: MainViewConfig,
  ): void {
    if (
      this.surfaces.attachMain(canvas, width, height, mode, yaw, this.mainProgramKey(), this.isMainAnimated(), view)
    ) {
      if (view?.interactive) this.mainDirtyFromInteraction = true
      this.wake()
    }
  }

  /** 更新主预览画布尺寸、几何体模式、轨道姿态或照明环境。 */
  configureMain(width: number, height: number, mode: PreviewMode, yaw: number, view?: MainViewConfig): void {
    if (this.surfaces.configureMain(width, height, mode, yaw, view)) {
      if (view?.interactive) this.mainDirtyFromInteraction = true
      this.wake()
    }
  }

  /** 卸载材质主预览画布。 */
  detachMain(canvas?: HTMLCanvasElement): void {
    this.surfaces.detachMain(canvas)
    if (!this.surfaces.main) {
      this.mainDirtyFromAnimation = false
      this.mainDirtyFromInteraction = false
      this.lastAnimDrawMs = 0
      this.wakeScheduledAt = 0
      this.mainGpuProbeInFlight = false
    }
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

  /** 导出当前激活输出节点的结果为单张 PNG 文件下载。 */
  async exportPNG(size: number, seconds: number, filename: string, channel?: BakeChannel): Promise<void> {
    const out = this.outputNode()
    await exportGraphPNG(this.ctx, this.store, this.graph, size, seconds, filename, {
      targetId: out?.id,
      channel,
      assets: this.assets,
      envIntensity: this.envIntensity,
      materialDefs: this.materialDefs,
      aggregates: this.aggregates,
      activeAggregate: this.currentActiveAggregate(),
      aggregateOutputPort: this.aggregateOutputPort || undefined,
    })
  }

  /** 单遍硬件 MRT 烘焙当前 `mrtOutput` 的全部已连接渲染目标并下载为 `.zip` 归档。 */
  async exportMrtZip(size: number, seconds: number, projectName: string): Promise<void> {
    const out = this.outputNode()
    await exportMrtArchiveZip(this.ctx, this.store, this.graph, size, seconds, projectName, {
      targetId: out?.id,
      assets: this.assets,
      envIntensity: this.envIntensity,
      materialDefs: this.materialDefs,
      aggregates: this.aggregates,
    })
  }

  /** 将当前或指定节点图离屏渲染为 PNG `Blob`。 */
  async renderBlob(width: number, height: number, seconds = 0, graphOverride?: Graph): Promise<Blob> {
    return renderGraphBlob(this.ctx, this.store, graphOverride ?? this.graph, width, height, seconds, undefined, {
      assets: this.assets,
      envIntensity: this.envIntensity,
      materialDefs: this.materialDefs,
      aggregates: this.aggregates,
      activeAggregate: this.currentActiveAggregate(),
      aggregateOutputPort: this.aggregateOutputPort || undefined,
    })
  }

  private handleProgramReady(fullKey: string): void {
    this.storeNeedsSync = true
    const matched = this.surfaces.markProgramReady(fullKey)
    this.surfaces.syncCompilingSet(this.programs)
    if (matched) this.wake()
  }

  private buildMainProgram(
    index: GraphIndex,
    outId: string | undefined,
    channel: PreviewChannel,
    fullKey: string,
  ): CompiledProgram {
    const out = outId ? index.nodes.get(outId) : undefined
    const uniforms = new Set<string>()
    const activeAgg = this.currentActiveAggregate()
    const { material, sphere, pbrScene } = makeSurfaceMaterial(index, out, this.store, uniforms, {
      sphere: true,
      channel,
      assets: this.assets,
      envSampler: this.ctx.samplePmrem,
      materialDefs: this.materialDefs,
      activeAggregate: activeAgg,
      aggregateOutputPort: this.aggregateOutputPort || undefined,
    })
    return { fullKey, material, sphere, pbrScene, uniforms }
  }

  private buildThumbProgram(index: GraphIndex, nodeId: string, fullKey: string): CompiledProgram {
    const node = index.nodes.get(nodeId)
    const uniforms = new Set<string>()
    const thumbShape: ThumbShape = resolveThumbShapeFromIndex(index, nodeId)
    const shadedThumb = Boolean(
      node && (isMaterialShaderKind(node.kind) || hasMaterialShaderAncestor(index, nodeId)),
    )
    const { material, sphere, pbrScene } = makeSurfaceMaterial(index, node, this.store, uniforms, {
      sphere: false,
      thumbnail: true,
      thumbShape,
      shadedThumb,
      assets: this.assets,
      envSampler: this.ctx.samplePmrem,
      materialDefs: this.materialDefs,
      activeAggregate: this.currentActiveAggregate(),
    })
    return { fullKey, material, sphere, pbrScene, uniforms }
  }

  /** 按需注册单次动画帧回调（不空转）。 */
  private wake(): void {
    if (this.disposed || this.rafId || this.ctx.status.value !== 'ready') return
    this.wakeScheduledAt = performance.now()
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = 0
      this.tick()
    })
  }

  /** 单帧调度：按 主预览(0) → 选中缩略图(1) → 可见缩略图(2) → 数值读数 的顺序执行绘制与预编译。 */
  private tick(): void {
    if (this.disposed || this.ctx.status.value !== 'ready') return

    const tickStart = performance.now()
    const rafDelayMs = this.wakeScheduledAt > 0 ? Math.max(0, tickStart - this.wakeScheduledAt) : 0
    this.wakeScheduledAt = 0

    if (this.storeNeedsSync) {
      this.storeNeedsSync = false
      const changed = this.store.sync(this.graph, this.index.nodes)
      for (const id of this.syncMaterialUniformNodes()) changed.add(id)
      for (const id of this.syncAggregateNodes()) changed.add(id)
      this.markAffectedDirty(changed)
    }
    this.store.seconds.value = this.seconds

    const snapshotIndex = this.index
    const out = this.outputNode()
    const outId = out?.id
    const channel = this.previewChannel
    let compilingChanged = false

    // 1. 主预览（最高优先级 0）
    const main = this.surfaces.main
    if (main && (main.dirty || main.activeProgramKey !== main.programKey)) {
      const mainKey = main.programKey
      const ready = this.programs.request(mainKey, 0, () =>
        this.buildMainProgram(snapshotIndex, outId, channel, mainKey),
      )
      if (ready) {
        const reason: MainDrawReason = this.mainDirtyFromInteraction
          ? 'interactive'
          : this.mainDirtyFromAnimation
            ? 'animation'
            : 'static'
        this.mainDirtyFromInteraction = false
        this.mainDirtyFromAnimation = false

        const programSwitched = main.activeProgramKey !== mainKey
        const drawStart = performance.now()
        if (ready.sphere) ready.sphere.value = main.mode !== 'plane' ? 1 : 0
        this.ctx.drawSurface(main.target, main.width, main.height, ready.material, main.mode, main.yaw, {
          pitch: main.pitch,
          zoom: main.zoom,
          exposure: main.exposure,
          envIntensity: main.envIntensity,
          pbrScene: ready.pbrScene,
        })
        const drawEnd = performance.now()
        const cpuMs = drawEnd - drawStart
        // 仅在连续动画播放时统计相邻帧间隔；交互与静态按需绘制受用户输入节奏决定，不作为帧率依据
        const intervalMs =
          reason === 'animation' && this.lastAnimDrawMs > 0 && drawEnd - this.lastAnimDrawMs < 500
            ? drawEnd - this.lastAnimDrawMs
            : null
        if (reason === 'animation') {
          this.lastAnimDrawMs = drawEnd
        } else {
          this.lastAnimDrawMs = 0
        }
        main.activeProgramKey = mainKey
        main.dirty = false

        if (this.mainFrameListeners.size > 0) {
          const width = main.width
          const height = main.height
          const gpuDone = !this.mainGpuProbeInFlight ? this.ctx.onQueueSubmittedWorkDone() : null
          if (gpuDone) {
            this.mainGpuProbeInFlight = true
            const probeEpoch = this.ctx.epoch
            void gpuDone
              .then(() => {
                this.mainGpuProbeInFlight = false
                if (this.disposed || this.ctx.epoch !== probeEpoch) return
                const finishNow = performance.now()
                this.emitMainFrameMetrics({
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
                this.mainGpuProbeInFlight = false
              })
          } else {
            this.emitMainFrameMetrics({
              timestamp: drawEnd,
              cpuMs,
              rafDelayMs,
              // 若上一帧 WebGPU 队列完成探针仍在飞行，仅透传 CPU/rAF 调度耗时避免稀释负载均值
              workMs: this.mainGpuProbeInFlight ? null : cpuMs,
              intervalMs,
              reason,
              width,
              height,
              programSwitched,
            })
          }
        }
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
        this.ctx.drawSurface(surface.target, surface.pixelSize, surface.pixelSize, ready.material, 'plane', 0, {
          envIntensity: this.envIntensity,
        })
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
      this.readoutKernel.dispatch(
        this.index,
        this.readoutPlan.items,
        this.readoutPlan.totalWords,
        this.materialDefs,
        this.currentActiveAggregate(),
        this.aggregatesStamp,
      )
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
    this.mainFrameListeners.clear()
    this.programs.clear()
    this.readoutKernel.dispose()
    this.assets.dispose()
    this.store.clear()
    await this.ctx.dispose()
  }
}

/** Vue 依赖注入键，用于在根组件与子组件之间共享 `GPUService`。 */
export const gpuServiceKey: InjectionKey<GPUService> = Symbol('StarryGPUService')
