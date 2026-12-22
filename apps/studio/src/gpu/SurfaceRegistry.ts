/**
 * 编辑器画布表面注册表。
 * 统一维护主预览表面（支持 2D 平面、四种 3D 几何体、双轴轨道旋转缩放、环境光与曝光）
 * 与各节点缩略图表面的挂载/卸载、尺寸与可见性更新、脏标记传播，以及首次编译骨架状态。
 */

import { shallowRef, type Ref } from 'vue'
import type { CanvasTarget } from 'three/webgpu'
import { is3DPreviewMode, type GPUContext, type PreviewMode } from './GPUContext'
import type { ProgramCache } from './ProgramCache'

/** 节点缩略图渲染表面状态。 */
export interface ThumbnailSurface {
  nodeId: string
  canvas: HTMLCanvasElement
  target: CanvasTarget
  programKey: string
  activeProgramKey: string
  pixelSize: number
  dirty: boolean
  visible: boolean
  animated: boolean
}

/** 主预览相机与照明视图选项。 */
export interface MainViewConfig {
  pitch?: number
  zoom?: number
  exposure?: number
  envIntensity?: number
  /** 为真时标记本次配置变更来自用户主动交互（如三维拖拽、滚轮缩放），用于自适应分辨率性能采样分类。 */
  interactive?: boolean
}

/** 材质主预览渲染表面状态。 */
export interface MainSurface {
  canvas: HTMLCanvasElement
  target: CanvasTarget
  programKey: string
  activeProgramKey: string
  width: number
  height: number
  mode: PreviewMode
  yaw: number
  pitch: number
  zoom: number
  exposure: number
  envIntensity: number
  dirty: boolean
  animated: boolean
}

/** 比较两个字符串集合是否完全一致，避免无效触发响应式更新。 */
function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

/** 编辑器主预览与节点缩略图表面的注册管理器。 */
export class SurfaceRegistry {
  /** 首次编译尚未产出首帧的可见缩略图节点 ID 集合（用于前端骨架占位展示）。 */
  readonly compilingNodes: Ref<ReadonlySet<string>> = shallowRef(new Set())

  private readonly ctx: GPUContext
  private readonly thumbnailsMap = new Map<string, ThumbnailSurface>()
  private mainSurface: MainSurface | null = null

  constructor(ctx: GPUContext) {
    this.ctx = ctx
  }

  /** 当前挂载的主预览表面。 */
  get main(): MainSurface | null {
    return this.mainSurface
  }

  /** 获取指定节点已挂载的缩略图表面。 */
  getThumbnail(nodeId: string): ThumbnailSurface | undefined {
    return this.thumbnailsMap.get(nodeId)
  }

  /** 遍历所有已挂载的缩略图表面。 */
  thumbnails(): IterableIterator<ThumbnailSurface> {
    return this.thumbnailsMap.values()
  }

  /** 挂载或更新主预览画布表面；若需要唤醒渲染返回 `true`。 */
  attachMain(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    mode: PreviewMode,
    yaw: number,
    programKey: string,
    animated: boolean,
    view?: MainViewConfig,
  ): boolean {
    if (this.mainSurface?.canvas === canvas) {
      return this.configureMain(width, height, mode, yaw, view)
    }
    if (this.mainSurface) {
      this.ctx.detach(this.mainSurface.target)
    }
    this.mainSurface = {
      canvas,
      target: this.ctx.attach(canvas),
      programKey,
      activeProgramKey: '',
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      mode,
      yaw,
      pitch: view?.pitch ?? 0.22,
      zoom: view?.zoom ?? 1,
      exposure: view?.exposure ?? 1,
      envIntensity: view?.envIntensity ?? 1,
      dirty: true,
      animated,
    }
    return true
  }

  /** 更新主预览表面尺寸、模式、轨道姿态或照明环境；若需要重绘返回 `true`。 */
  configureMain(
    width: number,
    height: number,
    mode: PreviewMode,
    yaw: number,
    view?: MainViewConfig,
  ): boolean {
    const main = this.mainSurface
    if (!main) return false
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    const pitch = view?.pitch ?? main.pitch
    const zoom = view?.zoom ?? main.zoom
    const exposure = view?.exposure ?? main.exposure
    const envIntensity = view?.envIntensity ?? main.envIntensity
    const is3D = is3DPreviewMode(mode)

    const changed =
      main.width !== w ||
      main.height !== h ||
      main.mode !== mode ||
      main.exposure !== exposure ||
      main.envIntensity !== envIntensity ||
      (is3D && (main.yaw !== yaw || main.pitch !== pitch || main.zoom !== zoom))

    main.width = w
    main.height = h
    main.mode = mode
    main.yaw = yaw
    main.pitch = pitch
    main.zoom = zoom
    main.exposure = exposure
    main.envIntensity = envIntensity

    if (changed) {
      main.dirty = true
      return true
    }
    return false
  }

  /** 卸载主预览表面。 */
  detachMain(canvas?: HTMLCanvasElement): void {
    if (!this.mainSurface) return
    if (canvas && this.mainSurface.canvas !== canvas) return
    this.ctx.detach(this.mainSurface.target)
    this.mainSurface = null
  }

  /** 挂载或更新节点缩略图表面；若需要唤醒渲染返回 `true`。 */
  attachThumbnail(
    nodeId: string,
    canvas: HTMLCanvasElement,
    pixelSize: number,
    visible: boolean,
    programKey: string,
    animated: boolean,
    programs: ProgramCache,
  ): boolean {
    const existing = this.thumbnailsMap.get(nodeId)
    if (existing) {
      if (existing.canvas === canvas) {
        return this.updateThumbnailState(nodeId, pixelSize, visible, programs)
      }
      this.ctx.detach(existing.target)
      this.thumbnailsMap.delete(nodeId)
    }

    const surface: ThumbnailSurface = {
      nodeId,
      canvas,
      target: this.ctx.attach(canvas),
      programKey,
      activeProgramKey: '',
      pixelSize: Math.max(64, Math.min(224, Math.round(pixelSize))),
      dirty: true,
      visible,
      animated,
    }
    this.thumbnailsMap.set(nodeId, surface)
    this.syncCompilingSet(programs)
    return visible
  }

  /** 更新缩略图分辨率或视口可见性；若需要唤醒渲染返回 `true`。 */
  updateThumbnailState(nodeId: string, pixelSize: number, visible: boolean, programs: ProgramCache): boolean {
    const surface = this.thumbnailsMap.get(nodeId)
    if (!surface) return false
    const clamped = Math.max(64, Math.min(224, Math.round(pixelSize)))
    let becameVisibleDirty = false
    let visibilityChanged = false
    if (surface.pixelSize !== clamped) {
      surface.pixelSize = clamped
      surface.dirty = true
    }
    if (surface.visible !== visible) {
      surface.visible = visible
      visibilityChanged = true
      if (visible && surface.dirty) becameVisibleDirty = true
    }
    // 仅在可见性实际变更时才刷新编译占位集合，避免平移缩放每帧触发 N 次全表扫描与 Set 分配
    if (visibilityChanged) {
      this.syncCompilingSet(programs)
    }
    return (surface.visible && surface.dirty) || becameVisibleDirty
  }

  /** 卸载指定节点的缩略图表面。 */
  detachThumbnail(nodeId: string, programs: ProgramCache, canvas?: HTMLCanvasElement): void {
    const surface = this.thumbnailsMap.get(nodeId)
    if (!surface) return
    if (canvas && surface.canvas !== canvas) return
    this.ctx.detach(surface.target)
    this.thumbnailsMap.delete(nodeId)
    this.syncCompilingSet(programs)
  }

  /** 节点图结构或编译期参数变化后，批量刷新所有表面的程序键与动画标记；若有变化返回 `true`。 */
  updateProgramKeys(
    mainProgramKey: string,
    mainAnimated: boolean,
    thumbKeyFor: (nodeId: string) => string,
    thumbAnimatedFor: (nodeId: string) => boolean,
  ): boolean {
    let anyChanged = false
    if (this.mainSurface) {
      if (mainProgramKey !== this.mainSurface.programKey) {
        this.mainSurface.dirty = true
        anyChanged = true
      }
      this.mainSurface.programKey = mainProgramKey
      this.mainSurface.animated = mainAnimated
    }

    for (const surface of this.thumbnailsMap.values()) {
      const nextKey = thumbKeyFor(surface.nodeId)
      const nextAnimated = thumbAnimatedFor(surface.nodeId)
      if (nextKey !== surface.programKey) {
        surface.dirty = true
        if (surface.visible) anyChanged = true
      }
      surface.programKey = nextKey
      surface.animated = nextAnimated
    }
    return anyChanged
  }

  /** 将所有表面强制标脏（如异步贴图解码完成需要重新渲染时调用）。 */
  markAllDirty(): boolean {
    let shouldWake = false
    if (this.mainSurface) {
      this.mainSurface.dirty = true
      shouldWake = true
    }
    for (const surface of this.thumbnailsMap.values()) {
      surface.dirty = true
      if (surface.visible) shouldWake = true
    }
    return shouldWake
  }

  /** 将受参数变更影响的主预览与缩略图表面标脏；若有可见表面变脏返回 `true`。 */
  markAffectedDirty(affected: ReadonlySet<string>, outputNodeId: string | undefined): boolean {
    let shouldWake = false
    if (this.mainSurface && outputNodeId && affected.has(outputNodeId)) {
      this.mainSurface.dirty = true
      shouldWake = true
    }
    for (const surface of this.thumbnailsMap.values()) {
      if (affected.has(surface.nodeId)) {
        surface.dirty = true
        if (surface.visible) shouldWake = true
      }
    }
    return shouldWake
  }

  /** 动画时钟推进时，将所有依赖时间的表面标脏；仅当主预览或可见缩略图受影响时返回 `true`。 */
  markAnimatedDirty(): boolean {
    let anyDirty = false
    if (this.mainSurface?.animated) {
      this.mainSurface.dirty = true
      anyDirty = true
    }
    for (const surface of this.thumbnailsMap.values()) {
      if (surface.animated) {
        surface.dirty = true
        if (surface.visible) anyDirty = true
      }
    }
    return anyDirty
  }

  /** 后台程序预编译完成时，将使用该程序键的表面标脏；若有命中返回 `true`。 */
  markProgramReady(fullKey: string): boolean {
    let matched = false
    if (this.mainSurface?.programKey === fullKey) {
      this.mainSurface.dirty = true
      matched = true
    }
    for (const surface of this.thumbnailsMap.values()) {
      if (surface.programKey === fullKey) {
        surface.dirty = true
        matched = true
      }
    }
    return matched
  }

  /** 收集当前活跃主预览与可见缩略图正在使用的程序键，供 ProgramCache LRU 淘汰时保护。 */
  collectActiveProgramKeys(): Set<string> {
    const pinned = new Set<string>()
    if (this.mainSurface?.programKey) pinned.add(this.mainSurface.programKey)
    if (this.mainSurface?.activeProgramKey) pinned.add(this.mainSurface.activeProgramKey)
    for (const surface of this.thumbnailsMap.values()) {
      if (!surface.visible) continue
      if (surface.programKey) pinned.add(surface.programKey)
      if (surface.activeProgramKey) pinned.add(surface.activeProgramKey)
    }
    return pinned
  }

  /** 设备恢复后，先安全卸载旧 `CanvasTarget` 再为所有仍挂载的画布重新创建目标并强制重绘。 */
  reattachAll(): void {
    if (this.mainSurface) {
      try {
        this.ctx.detach(this.mainSurface.target)
      } catch {
        /* 忽略旧设备销毁阶段卸载异常 */
      }
      this.mainSurface.target = this.ctx.attach(this.mainSurface.canvas)
      this.mainSurface.activeProgramKey = ''
      this.mainSurface.dirty = true
    }
    for (const surface of this.thumbnailsMap.values()) {
      try {
        this.ctx.detach(surface.target)
      } catch {
        /* 忽略旧设备销毁阶段卸载异常 */
      }
      surface.target = this.ctx.attach(surface.canvas)
      surface.activeProgramKey = ''
      surface.dirty = true
    }
  }

  /** 按优先级收集当前需要绘制的可见缩略图列表（选中节点优先于其余可见节点）。 */
  collectDirtyVisibleThumbnails(selectedId: string): ThumbnailSurface[] {
    const list: ThumbnailSurface[] = []
    for (const surface of this.thumbnailsMap.values()) {
      if (!surface.visible) continue
      if (surface.dirty || surface.activeProgramKey !== surface.programKey) {
        list.push(surface)
      }
    }
    list.sort((a, b) => {
      const pa = a.nodeId === selectedId ? 1 : 2
      const pb = b.nodeId === selectedId ? 1 : 2
      return pa - pb
    })
    return list
  }

  /** 重新计算处于首次编译等待中的可见缩略图集合（已编译失败的键自动退出等待态）。 */
  syncCompilingSet(programs: ProgramCache): void {
    const next = new Set<string>()
    for (const surface of this.thumbnailsMap.values()) {
      if (!surface.visible || surface.activeProgramKey !== '') continue
      if (!programs.get(surface.programKey) && !programs.isFailed(surface.programKey)) {
        next.add(surface.nodeId)
      }
    }
    if (!sameStringSet(next, this.compilingNodes.value)) {
      this.compilingNodes.value = next
    }
  }

  /** 卸载所有已注册表面。 */
  disposeAll(): void {
    if (this.mainSurface) {
      this.ctx.detach(this.mainSurface.target)
      this.mainSurface = null
    }
    for (const surface of this.thumbnailsMap.values()) {
      this.ctx.detach(surface.target)
    }
    this.thumbnailsMap.clear()
  }
}
