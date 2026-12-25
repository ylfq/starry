/**
 * 统一 GPU 帧调度与渲染编排服务。
 * 组合双场景设备上下文、共享 Uniform 仓库、贴图资产仓库、异步程序缓存、表面注册表、遥测采集器与数值读数内核，
 * 仅在存在脏表面或待派发读数时挂载 `requestAnimationFrame`，空闲时零开销。
 */

import { ref, shallowRef, watch, type InjectionKey, type Ref, type WatchStopHandle } from 'vue'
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
  nodeStructuralStamp,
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
} from '../../graph'
import { TextureAssetStore } from '../assets/TextureAssetStore'
import { GPUContext } from '../core/GPUContext'
import { UniformStore } from '../core/UniformStore'
import {
  captureGraphPreviewPng,
  exportGraphPNG,
  exportMrtArchiveZip,
  type CapturePreviewOptions,
} from '../export/TextureExporter'
import { ReadoutKernel } from '../readout/ReadoutKernel'
import { emptyReadoutPlan, planGraphReadouts, type GraphReadoutPlan } from '../readout/ReadoutPlanner'
import { makeSurfaceMaterial } from '../shading/MaterialFactory'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  type BakeChannel,
  type MainFrameMetrics,
  type MainViewConfig,
  type PreviewChannel,
  type PreviewMode,
  type TextureAssetRecord,
  type ToneMappingMode,
} from '../types'
import { FrameTelemetry } from './FrameTelemetry'
import { ProgramCache, type CompiledProgram } from './ProgramCache'
import { sameStringSet, SurfaceRegistry } from './SurfaceRegistry'

/** 动画播放期间标量读数 GPU→CPU 回读最小时间间隔（10Hz，显著减少管线同步等待）。 */
const ANIMATED_READOUT_INTERVAL_MS = 100

/** 工作室全局 GPU 渲染与回读调度服务。 */
export class GPUService {
  readonly ctx = new GPUContext()
  readonly store = new UniformStore()
  readonly assets: TextureAssetStore
  readonly programs: ProgramCache
  readonly readoutKernel: ReadoutKernel
  private readonly surfaces: SurfaceRegistry
  private readonly telemetry: FrameTelemetry

  /** 需要展示标量读数的节点 ID 集合。 */
  readonly readoutNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 输出随采样坐标（UV 或三维几何）逐像素变化的空间节点 ID 集合。 */
  readonly spatialNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())
  /** 首次编译尚未产出首帧的缩略图节点 ID 集合（透传自表面注册表）。 */
  readonly compilingNodes: Ref<ReadonlySet<string>>
  /** 主预览材质是否处于后台预热编译中（透传自表面注册表）。 */
  readonly mainCompiling: Ref<boolean>
  /** 当前主预览正在呈现的终点类型。 */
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
  private lastNodesStructuralStamp = ''

  private preferredOutput: OutputKind = 'materialOutput'
  private previewChannel: PreviewChannel = 'target0'
  private envIntensity = 1
  private toneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING
  private exposure = DEFAULT_EXPOSURE
  private selectedId = ''
  private seconds = 0
  private storeNeedsSync = false
  private readoutsDirty = false
  private lastAnimatedReadoutMs = 0
  private rafId = 0
  private disposed = false

  private unsubRecovered: (() => void) | null = null
  private stopStatusWatch: WatchStopHandle | null = null

  constructor() {
    this.surfaces = new SurfaceRegistry(this.ctx)
    this.telemetry = new FrameTelemetry(this.ctx)
    this.compilingNodes = this.surfaces.compilingNodes
    this.mainCompiling = this.surfaces.mainCompiling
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

    this.unsubRecovered = this.ctx.onRecovered(() => {
      this.programs.clear()
      this.store.clear()
      this.assets.markAllNeedsUpdate()
      this.readoutKernel.reset()
      this.surfaces.reattachAll()
      this.telemetry.reset()
      this.lastReadoutKey = this.computeReadoutKey()
      this.storeNeedsSync = true
      this.readoutsDirty = true
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    })

    this.stopStatusWatch = watch(this.ctx.status, status => {
      if (status === 'ready') this.wake()
    })
  }

  /** 初始化底层 WebGPU 设备并唤醒首帧渲染。 */
  async init(): Promise<void> {
    await this.ctx.init()
    this.wake()
  }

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

  setAggregateOutputPort(portKey: string): void {
    if (this.aggregateOutputPort === portKey) return
    this.aggregateOutputPort = portKey
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  setPreferredOutput(kind: OutputKind): void {
    if (this.preferredOutput === kind) return
    this.preferredOutput = kind
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  setPreviewChannel(channel: PreviewChannel): void {
    if (this.previewChannel === channel) return
    this.previewChannel = channel
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  setToneMapping(mode: ToneMappingMode): void {
    if (this.toneMapping === mode) return
    this.toneMapping = mode
    if (this.surfaces.main) {
      this.surfaces.main.toneMapping = mode
    }
    if (this.refreshProgramKeys()) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    } else if (this.surfaces.main) {
      this.surfaces.main.dirty = true
      this.wake()
    }
  }

  setExposure(exposure: number): void {
    const clamped = clampExposure(exposure)
    if (Object.is(this.exposure, clamped)) return
    this.exposure = clamped
    if (this.surfaces.main) {
      this.surfaces.main.exposure = clamped
      this.surfaces.main.dirty = true
      this.telemetry.markInteraction()
      this.wake()
    }
  }

  setEnvIntensity(intensity: number): void {
    const clamped = Number.isFinite(intensity) ? Math.max(0, intensity) : 1
    if (Object.is(this.envIntensity, clamped)) return
    this.envIntensity = clamped

    let shouldWake = false
    if (this.surfaces.main) {
      this.surfaces.main.envIntensity = clamped
      this.surfaces.main.dirty = true
      this.telemetry.markInteraction()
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

  setAssets(records: Readonly<Record<string, TextureAssetRecord>> | undefined): void {
    if (this.assets.syncAssets(records)) {
      if (this.surfaces.markAllDirty()) this.wake()
    }
  }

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

  private syncAggregateNodes(): Set<string> {
    const changedNodeIds = new Set<string>()
    if (!this.store.syncAggregateInputs(this.currentActiveAggregate())) return changedNodeIds
    for (const node of this.graph.nodes) {
      if (node.kind === AGGREGATE_INPUT_KIND) changedNodeIds.add(node.id)
    }
    return changedNodeIds
  }

  setAggregates(
    aggregates: readonly AggregateNodeDef[] | undefined,
    activeAggregateId: string | null,
    nextGraph: Graph = this.graph,
  ): void {
    this.aggregates = (aggregates ?? []).map(cloneAggregateDef)
    const activeChanged = this.activeAggregateId !== activeAggregateId
    this.activeAggregateId = activeAggregateId
    const nextStamp = `${activeAggregateId ?? ''}|${aggregateDefsStructuralStamp(this.aggregates, activeAggregateId)}`
    // 切换项目时，旧图的自定义节点可能已注销。由紧随其后的 setGraph 用新图同步输入和读数。
    if (nextGraph !== this.graph) {
      this.aggregatesStamp = nextStamp
      return
    }
    let shouldWake = this.markAffectedDirty(this.syncAggregateNodes(), true)
    if (nextStamp !== this.aggregatesStamp || activeChanged) {
      this.aggregatesStamp = nextStamp
      this.rebuildReadoutPlan()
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

  private rebuildReadoutPlan(): void {
    this.readoutPlan = planGraphReadouts(this.graph, this.index, this.currentActiveAggregate())
    if (!sameStringSet(this.readoutPlan.readoutNodeIds, this.readoutNodes.value)) {
      this.readoutNodes.value = this.readoutPlan.readoutNodeIds
    }
    if (!sameStringSet(this.readoutPlan.spatialNodes, this.spatialNodes.value)) {
      this.spatialNodes.value = this.readoutPlan.spatialNodes
    }
  }

  private computeNodesStructuralStamp(): string {
    return this.graph.nodes
      .map(node => `${node.id}:${nodeStructuralStamp(node)}:${node.previewShape ?? ''}`)
      .join(';')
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
    const tmKey = isOutputKind(out.kind) ? `:tm(${this.toneMapping})` : ''
    return `main:${out.kind}:${ch}:${subgraphKey(this.index, out.id)}${vertKey}${defsKey}${aggKey}${tmKey}`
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
      this.telemetry.markInteraction()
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
    this.lastNodesStructuralStamp = this.computeNodesStructuralStamp()
    this.rebuildReadoutPlan()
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

  /** 节点属性修改时同步共享 uniform；仅在编译期配置或缩略图形态变动时才重算整图程序键。 */
  syncParams(resolved?: Graph): void {
    if (resolved && resolved !== this.graph) {
      this.setGraph(resolved)
      return
    }
    let shouldWake = false
    const nextStructural = this.computeNodesStructuralStamp()
    if (nextStructural !== this.lastNodesStructuralStamp) {
      this.lastNodesStructuralStamp = nextStructural
      this.rebuildReadoutPlan()
      if (this.refreshProgramKeys()) shouldWake = true
      const nextReadoutKey = this.computeReadoutKey()
      if (nextReadoutKey !== this.lastReadoutKey) {
        this.lastReadoutKey = nextReadoutKey
        this.readoutsDirty = true
        shouldWake = true
      }
    }
    const changed = this.store.sync(this.graph, this.index.nodes)
    if (this.markAffectedDirty(changed, true)) shouldWake = true
    if (shouldWake) {
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  /** 更新全局动画时间，仅唤醒依赖时间的表面；连续播放时对标量回读执行 10Hz 节流。 */
  setSeconds(seconds: number): void {
    if (Object.is(this.seconds, seconds)) return
    const delta = Math.abs(seconds - this.seconds)
    this.seconds = seconds
    let anyDirty = this.surfaces.markAnimatedDirty()
    if (this.surfaces.main?.animated) {
      this.telemetry.markAnimation()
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
    return this.telemetry.subscribe(listener)
  }

  /** 挂载或更新材质主预览画布。 */
  attachMain(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    mode: PreviewMode,
    yaw: number,
    view?: MainViewConfig,
  ): void {
    const mergedView: MainViewConfig = {
      ...view,
      exposure: view?.exposure ?? this.exposure,
      toneMapping: view?.toneMapping ?? this.toneMapping,
      envIntensity: view?.envIntensity ?? this.envIntensity,
    }
    if (
      this.surfaces.attachMain(
        canvas,
        width,
        height,
        mode,
        yaw,
        this.mainProgramKey(),
        this.isMainAnimated(),
        mergedView,
      )
    ) {
      if (view?.interactive) this.telemetry.markInteraction()
      this.surfaces.syncCompilingSet(this.programs)
      this.wake()
    }
  }

  detachMain(canvas?: HTMLCanvasElement): void {
    this.surfaces.detachMain(canvas)
    if (!this.surfaces.main) {
      this.telemetry.reset()
    }
  }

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

  updateThumbnailState(nodeId: string, pixelSize: number, visible: boolean): void {
    if (this.surfaces.updateThumbnailState(nodeId, pixelSize, visible, this.programs)) {
      this.wake()
    }
  }

  detachThumbnail(nodeId: string, canvas?: HTMLCanvasElement): void {
    this.surfaces.detachThumbnail(nodeId, this.programs, canvas)
  }

  /** 返回当前主预览轨道相机视角快照（供 MCP 截图继承当前用户视角）。 */
  getMainCameraSnapshot(): { readonly yaw: number; readonly pitch: number; readonly zoom: number } {
    const main = this.surfaces.main
    return {
      yaw: main?.yaw ?? 0,
      pitch: main?.pitch ?? 0.22,
      zoom: main?.zoom ?? 1,
    }
  }

  /** 离屏捕获当前着色器 3D 视窗、2D 烘焙纹理或指定中间节点的 PNG Base64 图像。 */
  async capturePreviewPng(
    options: Omit<
      CapturePreviewOptions,
      'assets' | 'materialDefs' | 'aggregates' | 'activeAggregate' | 'targetId'
    > & {
      readonly resolvedGraph?: Graph | undefined
      readonly targetId?: string | undefined
      readonly aggregatesOverride?: readonly AggregateNodeDef[] | undefined
      readonly activeAggregateOverride?: AggregateNodeDef | null | undefined
      readonly materialDefsOverride?:
        | {
            readonly uniforms?: readonly MaterialUniformDef[] | undefined
            readonly attributes?: readonly MaterialAttributeDef[] | undefined
          }
        | undefined
    },
  ): Promise<{ readonly base64: string; readonly width: number; readonly height: number }> {
    const graphToRender = options.resolvedGraph ?? this.graph
    const cam = this.getMainCameraSnapshot()
    const out = this.outputNode()
    return captureGraphPreviewPng(this.ctx, this.store, graphToRender, {
      source: options.source,
      width: options.width,
      height: options.height,
      seconds: options.seconds,
      mode: options.mode ?? this.surfaces.main?.mode ?? 'sphere',
      channel: options.channel ?? this.previewChannel,
      nodeId: options.nodeId,
      targetId: options.targetId ?? out?.id,
      envIntensity: options.envIntensity ?? this.envIntensity,
      yaw: options.yaw ?? cam.yaw,
      pitch: options.pitch ?? cam.pitch,
      zoom: options.zoom ?? cam.zoom,
      toneMapping: options.toneMapping ?? this.toneMapping,
      exposure: options.exposure ?? this.exposure,
      assets: this.assets,
      materialDefs: options.materialDefsOverride ?? this.materialDefs,
      aggregates: options.aggregatesOverride ?? this.aggregates,
      activeAggregate:
        options.activeAggregateOverride !== undefined
          ? options.activeAggregateOverride
          : this.currentActiveAggregate(),
      aggregateOutputPort: options.aggregateOutputPort ?? (this.aggregateOutputPort || undefined),
    })
  }

  /** 导出当前激活输出节点的结果为单张 PNG 文件下载。 */
  async exportPNG(
    size: number,
    seconds: number,
    filename: string,
    channel?: BakeChannel,
    toneMapping?: ToneMappingMode,
    exposure?: number,
  ): Promise<void> {
    const out = this.outputNode()
    await exportGraphPNG(this.ctx, this.store, this.graph, size, seconds, filename, {
      targetId: out?.id,
      channel,
      assets: this.assets,
      envIntensity: this.envIntensity,
      toneMapping: toneMapping ?? this.toneMapping,
      exposure: exposure ?? this.exposure,
      materialDefs: this.materialDefs,
      aggregates: this.aggregates,
      activeAggregate: this.currentActiveAggregate(),
      aggregateOutputPort: this.aggregateOutputPort || undefined,
    })
  }

  /** 单遍硬件 MRT 烘焙当前 `mrtOutput` 的全部已连接渲染目标并下载为 `.zip` 归档。 */
  async exportMrtZip(
    size: number,
    seconds: number,
    projectName: string,
    toneMapping?: ToneMappingMode,
    exposure?: number,
  ): Promise<void> {
    const out = this.outputNode()
    await exportMrtArchiveZip(this.ctx, this.store, this.graph, size, seconds, projectName, {
      targetId: out?.id,
      assets: this.assets,
      envIntensity: this.envIntensity,
      toneMapping: toneMapping ?? this.toneMapping,
      exposure: exposure ?? this.exposure,
      materialDefs: this.materialDefs,
      aggregates: this.aggregates,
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
    toneMapping: ToneMappingMode,
    fullKey: string,
  ): CompiledProgram {
    const out = outId ? index.nodes.get(outId) : undefined
    const uniforms = new Set<string>()
    const { material, sphere, pbrScene } = makeSurfaceMaterial(index, out, this.store, uniforms, {
      sphere: true,
      channel,
      assets: this.assets,
      envSampler: this.ctx.samplePmrem,
      materialDefs: this.materialDefs,
      activeAggregate: this.currentActiveAggregate(),
      aggregateOutputPort: this.aggregateOutputPort || undefined,
      toneMapping,
    })
    return { fullKey, material, sphere, pbrScene, toneMapping, uniforms }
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

  private wake(): void {
    if (this.disposed || this.rafId || this.ctx.status.value !== 'ready') return
    this.telemetry.noteWakeScheduled(performance.now())
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = 0
      this.tick()
    })
  }

  private tick(): void {
    if (this.disposed || this.ctx.status.value !== 'ready') return

    const rafDelayMs = this.telemetry.consumeRafDelay(performance.now())

    if (this.storeNeedsSync) {
      this.storeNeedsSync = false
      const changed = this.store.sync(this.graph, this.index.nodes)
      for (const id of this.syncMaterialUniformNodes()) changed.add(id)
      for (const id of this.syncAggregateNodes()) changed.add(id)
      this.markAffectedDirty(changed)
    }
    this.store.seconds.value = this.seconds

    const snapshotIndex = this.index
    const outId = this.outputNode()?.id
    const channel = this.previewChannel
    let compilingChanged = false

    // 1. 主预览（最高优先级 0）
    const main = this.surfaces.main
    if (main && (main.dirty || main.activeProgramKey !== main.programKey)) {
      const mainKey = main.programKey
      const mainToneMapping = this.toneMapping
      const ready = this.programs.request(mainKey, 0, () =>
        this.buildMainProgram(snapshotIndex, outId, channel, mainToneMapping, mainKey),
      )
      if (ready) {
        const reason = this.telemetry.consumeDrawReason()
        const programSwitched = main.activeProgramKey !== mainKey
        const drawStart = performance.now()
        if (ready.sphere) ready.sphere.value = main.mode !== 'plane' ? 1 : 0
        this.ctx.drawSurface(main.target, main.width, main.height, ready.material, main.mode, main.yaw, {
          pitch: main.pitch,
          zoom: main.zoom,
          exposure: main.exposure,
          toneMapping: ready.toneMapping ?? main.toneMapping,
          envIntensity: main.envIntensity,
          pbrScene: ready.pbrScene,
        })
        const drawEnd = performance.now()
        main.activeProgramKey = mainKey
        main.dirty = false
        if (programSwitched) compilingChanged = true
        this.telemetry.recordMainDraw(drawStart, drawEnd, rafDelayMs, reason, main.width, main.height, programSwitched)
      } else if (main.activeProgramKey !== mainKey) {
        compilingChanged = true
      }
    }

    // 2. 缩略图按优先级绘制：选中节点 (1) > 其他可见节点 (2)
    for (const surface of this.surfaces.collectDirtyVisibleThumbnails(this.selectedId)) {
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

    // 3. 派发数值读数计算（复用已缓存的 `lastReadoutKey`，避免动画节拍重复构造子图键）
    if (this.readoutsDirty || this.readoutKernel.needsCatchup) {
      this.readoutsDirty = false
      this.readoutKernel.dispatch(
        this.index,
        this.readoutPlan.items,
        this.readoutPlan.totalWords,
        this.lastReadoutKey,
        this.materialDefs,
        this.currentActiveAggregate(),
      )
    }
  }

  /** 彻底销毁渲染服务及其所有 GPU 资源与事件订阅。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.unsubRecovered?.()
    this.unsubRecovered = null
    this.stopStatusWatch?.()
    this.stopStatusWatch = null
    this.surfaces.disposeAll()
    this.telemetry.dispose()
    this.programs.clear()
    this.readoutKernel.dispose()
    this.assets.dispose()
    this.store.clear()
    await this.ctx.dispose()
  }
}

/** Vue 依赖注入键，用于在根组件与子组件之间共享 `GPUService`。 */
export const gpuServiceKey: InjectionKey<GPUService> = Symbol('StarryGPUService')
