/**
 * 场景单个引用着色器项目的独立 GPU 运行时实例（解决多项目节点 ID 与 UniformStore 冲突，隔离自定义聚合作用域）。
 *
 * 每个被引用的着色器项目对应一份独立的 `ShaderRuntime`：
 * - 持有独立 `UniformStore`，与全局编辑器的 `GPUService.store` 及其他项目完全隔离；
 * - 类型求解与材质构建严格包裹在 `withIsolatedAggregates(该项目的 aggregates)` 中；
 * - 复用 `makeSurfaceMaterial`（即 `buildMrtSurfaceMaterial` 的 target0 分支），光照与单着色器预览 100% 一致；
 * - 实时编辑该项目时：改数值参数仅同步 `UniformStore` 零重编译；改结构或切换色调映射时通过代理网格后台预编译后无缝替换。
 */

import {
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  Uint16BufferAttribute,
  type NodeMaterial,
} from 'three/webgpu'
import {
  aggregateDefsStructuralStamp,
  cloneAggregateDef,
  cloneMaterialAttributeDef,
  cloneMaterialUniformDef,
  indexResolvedGraph,
  isOutputKind,
  makeNode,
  materialDefsStructuralStamp,
  nodeStructuralStamp,
  resolveGraphDetailed,
  subgraphKey,
  usesTimeFromIndex,
  withIsolatedAggregates,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type GraphIndex,
  type MaterialAttributeDef,
  type MaterialUniformDef,
} from '../../graph'
import type { TextureAssetStore } from '../assets/TextureAssetStore'
import type { GPUContext } from '../core/GPUContext'
import { UniformStore } from '../core/UniformStore'
import { makeSurfaceMaterial } from '../shading/MaterialFactory'
import { DEFAULT_TONE_MAPPING, type ToneMappingMode } from '../types'
import type { SceneShaderOutputTarget, ShaderRuntimeStatus } from './SceneTypes'

/** 供给 `ShaderRuntime` 构建或增量同步的着色器项目负载。 */
export interface ShaderProjectPayload {
  readonly graph: Graph
  readonly uniforms?: readonly MaterialUniformDef[] | undefined
  readonly attributes?: readonly MaterialAttributeDef[] | undefined
  readonly aggregates?: readonly AggregateNodeDef[] | undefined
}

let sharedProxyGeometry: SphereGeometry | null = null
function getProxyGeometry(): SphereGeometry {
  if (!sharedProxyGeometry) {
    const geo = new SphereGeometry(0.5, 8, 6)
    geo.computeTangents()
    const count = geo.getAttribute('position').count
    const uv0 = geo.getAttribute('uv')
    if (uv0) {
      for (const alias of ['uv1', 'uv2', 'uv3'] as const) geo.setAttribute(alias, uv0)
    }
    geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3))
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4))
    const weights = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) weights[i * 4] = 1
    geo.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
    sharedProxyGeometry = geo
  }
  return sharedProxyGeometry
}

/** 构造内置灰模（Clay）材质：使用同一套 TSL Standard 棚拍光照，未分配部件与场景光照观感完全一致。 */
export function buildClayMaterial(
  ctx: GPUContext,
  assets: TextureAssetStore,
  toneMapping: ToneMappingMode,
): { material: NodeMaterial; store: UniformStore } {
  const std = makeNode('standardMaterial', 0, 0)
  std.id = 'clay-standard'
  std.params.baseColor = '#8c949e'
  std.params.roughness = 0.62
  std.params.metallic = 0.04
  const out = makeNode('materialOutput', 240, 0)
  out.id = 'clay-output'
  const graph: Graph = {
    nodes: [std, out],
    edges: [{ from: std.id, to: out.id, input: 'color' }],
  }
  const store = new UniformStore()
  const used = new Set<string>()
  const index = indexResolvedGraph(graph)
  const { material } = makeSurfaceMaterial(index, out, store, used, {
    sphere: true,
    channel: 'target0',
    assets,
    envSampler: ctx.samplePmrem,
    toneMapping,
  })
  store.sync(graph, index.nodes)
  return { material, store }
}

/** 构造内置品红灰「缺失」材质（被引用的着色器项目已删除或损坏时兜底显示）。 */
export function buildMissingMaterial(
  ctx: GPUContext,
  assets: TextureAssetStore,
  toneMapping: ToneMappingMode,
): { material: NodeMaterial; store: UniformStore } {
  const std = makeNode('standardMaterial', 0, 0)
  std.id = 'missing-standard'
  std.params.baseColor = '#b04884'
  std.params.roughness = 0.52
  std.params.metallic = 0.05
  std.params.emissive = '#6b1847'
  std.params.emissiveIntensity = 0.35
  const out = makeNode('materialOutput', 240, 0)
  out.id = 'missing-output'
  const graph: Graph = {
    nodes: [std, out],
    edges: [{ from: std.id, to: out.id, input: 'color' }],
  }
  const store = new UniformStore()
  const used = new Set<string>()
  const index = indexResolvedGraph(graph)
  const { material } = makeSurfaceMaterial(index, out, store, used, {
    sphere: true,
    channel: 'target0',
    assets,
    envSampler: ctx.samplePmrem,
    toneMapping,
  })
  store.sync(graph, index.nodes)
  return { material, store }
}

/** 在给定节点图中按引用的 `output` 策略挑选片元输出节点。 */
function pickSceneOutputNode(graph: Graph, outputPref: SceneShaderOutputTarget): GNode | undefined {
  if (outputPref === 'materialOutput') {
    return graph.nodes.find(n => n.kind === 'materialOutput') ?? graph.nodes.find(n => n.kind === 'mrtOutput')
  }
  if (outputPref === 'mrtOutput') {
    return graph.nodes.find(n => n.kind === 'mrtOutput') ?? graph.nodes.find(n => n.kind === 'materialOutput')
  }
  // auto：优先 materialOutput，其次 mrtOutput（只取 target0）
  return (
    graph.nodes.find(n => n.kind === 'materialOutput') ??
    graph.nodes.find(n => n.kind === 'mrtOutput') ??
    graph.nodes.find(n => isOutputKind(n.kind))
  )
}

/** 单个引用着色器项目的独立 WebGPU 材质编译与 Uniform 同步运行时。 */
export class ShaderRuntime {
  readonly refId: string
  projectId: string
  output: SceneShaderOutputTarget

  readonly store = new UniformStore()

  status: ShaderRuntimeStatus = 'idle'
  errorMessage = ''
  material: NodeMaterial | null = null
  usesTime = false
  requiredAttributes: MaterialAttributeDef[] = []
  requiredBuiltinAttributes: { readonly name: string; readonly type: MaterialAttributeDef['type'] }[] = []

  private readonly ctx: GPUContext
  private readonly assets: TextureAssetStore
  private readonly onMaterialSwapped: (runtime: ShaderRuntime) => void
  private readonly onUniformUpdated: (runtime: ShaderRuntime) => void

  private resolvedGraph: Graph | null = null
  private graphIndex: GraphIndex | null = null
  private materialDefs: { uniforms: MaterialUniformDef[]; attributes: MaterialAttributeDef[] } = {
    uniforms: [],
    attributes: [],
  }
  private aggregates: AggregateNodeDef[] = []
  private usedUniforms = new Set<string>()
  private compiledKey = ''
  private compileSeq = 0
  private disposed = false

  constructor(
    refId: string,
    projectId: string,
    output: SceneShaderOutputTarget,
    ctx: GPUContext,
    assets: TextureAssetStore,
    callbacks: {
      onMaterialSwapped: (runtime: ShaderRuntime) => void
      onUniformUpdated: (runtime: ShaderRuntime) => void
    },
  ) {
    this.refId = refId
    this.projectId = projectId
    this.output = output
    this.ctx = ctx
    this.assets = assets
    this.onMaterialSwapped = callbacks.onMaterialSwapped
    this.onUniformUpdated = callbacks.onUniformUpdated
  }

  /** 将该运行时标记为缺失（项目已删除或校验失败）。 */
  markMissing(reason = '引用的着色器项目已缺失'): void {
    this.compileSeq++
    this.disposeCurrentMaterial()
    this.resolvedGraph = null
    this.graphIndex = null
    this.usesTime = false
    this.requiredAttributes = []
    this.requiredBuiltinAttributes = []
    this.compiledKey = ''
    this.status = 'missing'
    this.errorMessage = reason
    this.onMaterialSwapped(this)
  }

  /** 更新动画秒数 Uniform。 */
  setSeconds(seconds: number): void {
    this.store.seconds.value = seconds
  }

  private computeProgramKey(
    index: GraphIndex,
    outNode: GNode | undefined,
    toneMapping: ToneMappingMode,
  ): string {
    if (!outNode) return `empty:${toneMapping}`
    const vert = this.resolvedGraph?.nodes.find(n => n.kind === 'vertexOutput')
    const vertKey = vert ? `:vert(${subgraphKey(index, vert.id)})` : ''
    const defsStamp = materialDefsStructuralStamp(this.materialDefs)
    const aggsStamp = aggregateDefsStructuralStamp(this.aggregates, null)
    const nodesStamp = (this.resolvedGraph?.nodes ?? [])
      .map(n => `${n.id}:${nodeStructuralStamp(n)}`)
      .join(';')
    return `scene:${outNode.kind}:${subgraphKey(index, outNode.id)}${vertKey}:defs(${defsStamp}):aggs(${aggsStamp}):nodes(${nodesStamp}):tm(${toneMapping})`
  }

  /**
   * 提交着色器项目数据并按需增量同步或后台重建材质：
   * - 仅数值参数变化时只写入独立 `UniformStore`，零重编译；
   * - 图结构、编译期开关、材质定义、聚合定义或色调映射变化时后台异步预编译后无缝替换。
   */
  syncPayload(
    payload: ShaderProjectPayload,
    toneMapping: ToneMappingMode = DEFAULT_TONE_MAPPING,
    options?: { readonly alreadyResolved?: boolean; readonly forceRebuild?: boolean },
  ): void {
    if (this.disposed) return

    const nextAggs = (payload.aggregates ?? []).map(cloneAggregateDef)
    const nextDefs = {
      uniforms: (payload.uniforms ?? []).map(cloneMaterialUniformDef),
      attributes: (payload.attributes ?? []).map(cloneMaterialAttributeDef),
    }

    const result = withIsolatedAggregates(nextAggs, () => {
      let resolved: Graph
      if (options?.alreadyResolved) {
        resolved = payload.graph
      } else {
        const solved = resolveGraphDetailed(payload.graph)
        if (!solved.ok) {
          return { ok: false as const, message: solved.diagnostic.message }
        }
        resolved = solved.graph
      }
      const index = indexResolvedGraph(resolved)
      const outNode = pickSceneOutputNode(resolved, this.output)
      const vertNode = resolved.nodes.find(n => n.kind === 'vertexOutput')
      const animated =
        (outNode ? usesTimeFromIndex(index, outNode.id) : false) ||
        (vertNode ? usesTimeFromIndex(index, vertNode.id) : false)
      return { ok: true as const, resolved, index, outNode, animated }
    })

    if (!result.ok) {
      this.compileSeq++
      this.status = 'error'
      this.errorMessage = result.message
      this.usesTime = false
      this.onMaterialSwapped(this)
      return
    }

    this.aggregates = nextAggs
    this.materialDefs = nextDefs
    this.resolvedGraph = result.resolved
    this.graphIndex = result.index
    this.usesTime = result.animated
    this.requiredAttributes = nextDefs.attributes
    const builtinRefs = new Map<string, MaterialAttributeDef['type']>()
    for (const edge of result.resolved.edges) {
      const fromNode = result.index.nodes.get(edge.from)
      if (!fromNode) continue
      if (fromNode.kind === 'geometry') {
        if (edge.output === 'vertexColor' || edge.output === 'vertexAlpha') {
          builtinRefs.set('color', 'color')
        } else if (edge.output === 'skinIndex') {
          builtinRefs.set('skinIndex', 'uvec4')
        } else if (edge.output === 'skinWeight') {
          builtinRefs.set('skinWeight', 'vec4')
        }
      } else if (fromNode.kind === 'uv') {
        if (edge.output === 'uv1' || edge.output === 'uv2' || edge.output === 'uv3') {
          builtinRefs.set(edge.output, 'uv')
        }
      }
    }
    this.requiredBuiltinAttributes = [...builtinRefs.entries()].map(([name, type]) => ({ name, type }))

    // 同步当前独立 UniformStore
    this.store.sync(result.resolved, result.index.nodes)
    this.store.syncMaterialUniforms(nextDefs.uniforms)

    const nextKey = withIsolatedAggregates(nextAggs, () =>
      this.computeProgramKey(result.index, result.outNode, toneMapping),
    )

    if (!options?.forceRebuild && nextKey === this.compiledKey && this.material) {
      this.status = 'ready'
      this.errorMessage = ''
      this.onUniformUpdated(this)
      return
    }

    // 结构或色调映射变化：后台代理网格异步预编译，避免闪烁
    this.triggerAsyncCompile(result.index, result.outNode, nextKey, toneMapping)
  }

  /** 色调映射切换或设备丢失恢复后强制按最新色调映射重新预编译。 */
  recompile(toneMapping: ToneMappingMode): void {
    if (this.disposed || !this.resolvedGraph || !this.graphIndex) return
    const outNode = pickSceneOutputNode(this.resolvedGraph, this.output)
    const nextKey = withIsolatedAggregates(this.aggregates, () =>
      this.computeProgramKey(this.graphIndex!, outNode, toneMapping),
    )
    this.store.sync(this.resolvedGraph, this.graphIndex.nodes)
    this.store.syncMaterialUniforms(this.materialDefs.uniforms)
    this.triggerAsyncCompile(this.graphIndex, outNode, nextKey, toneMapping)
  }

  /** 设备丢失恢复后清空独立 UniformStore 并重建管线。 */
  handleDeviceRecovered(toneMapping: ToneMappingMode): void {
    if (this.disposed) return
    this.disposeCurrentMaterial()
    this.store.clear()
    this.compiledKey = ''
    if (this.resolvedGraph && this.graphIndex) {
      this.recompile(toneMapping)
    }
  }

  private triggerAsyncCompile(
    index: GraphIndex,
    outNode: GNode | undefined,
    targetKey: string,
    toneMapping: ToneMappingMode,
  ): void {
    const seq = ++this.compileSeq
    if (this.ctx.status.value !== 'ready') {
      // WebGPU 尚未就绪时挂起等待，待 SceneRenderer 监听 ctx.status === 'ready' 后统一编译
      this.status = 'idle'
      this.errorMessage = ''
      this.onUniformUpdated(this)
      return
    }
    const startEpoch = this.ctx.epoch
    this.status = 'compiling'
    this.errorMessage = ''
    this.onUniformUpdated(this)

    let builtMaterial: NodeMaterial | null = null
    const nextUniforms = new Set<string>()
    try {
      builtMaterial = withIsolatedAggregates(this.aggregates, () => {
        if (!outNode) {
          const fallback = new MeshBasicNodeMaterial()
          fallback.colorNode = null
          fallback.toneMapped = false
          return fallback
        }
        const handle = makeSurfaceMaterial(index, outNode, this.store, nextUniforms, {
          sphere: true,
          channel: 'target0',
          assets: this.assets,
          envSampler: this.ctx.samplePmrem,
          materialDefs: this.materialDefs,
          toneMapping,
        })
        return handle.material
      })
    } catch (err) {
      this.store.release(nextUniforms)
      this.status = 'error'
      this.errorMessage = err instanceof Error ? err.message : '着色器构建失败'
      this.onMaterialSwapped(this)
      return
    }

    const proxyScene = new Scene()
    proxyScene.background = this.ctx.envBackgroundTexture
    const proxyCamera = new PerspectiveCamera(38, 1, 0.1, 40)
    proxyCamera.position.set(0, 0.35, 3.2)
    proxyCamera.lookAt(0, 0, 0)
    const proxyMesh = new Mesh(getProxyGeometry(), builtMaterial)
    proxyScene.add(proxyMesh)

    void this.ctx
      .compileCustomScene(proxyScene, proxyCamera, { toneMapping })
      .then(() => {
        if (this.disposed || seq !== this.compileSeq || this.ctx.epoch !== startEpoch) {
          builtMaterial?.dispose()
          this.store.release(nextUniforms)
          return
        }
        const prevMaterial = this.material
        const prevUniforms = this.usedUniforms
        this.material = builtMaterial
        this.usedUniforms = nextUniforms
        this.compiledKey = targetKey
        this.status = 'ready'
        this.errorMessage = ''
        if (prevMaterial) prevMaterial.dispose()
        if (prevUniforms.size > 0) this.store.release(prevUniforms)
        this.onMaterialSwapped(this)
      })
      .catch(err => {
        builtMaterial?.dispose()
        this.store.release(nextUniforms)
        if (this.disposed || seq !== this.compileSeq || this.ctx.epoch !== startEpoch) return
        this.status = 'error'
        this.errorMessage = err instanceof Error ? err.message : '管线编译失败'
        this.onMaterialSwapped(this)
      })
  }

  private disposeCurrentMaterial(): void {
    if (this.material) {
      try {
        this.material.dispose()
      } catch {
        /* 忽略旧设备释放异常 */
      }
      this.material = null
    }
    if (this.usedUniforms.size > 0) {
      this.store.release(this.usedUniforms)
      this.usedUniforms = new Set()
    }
  }

  dispose(): void {
    this.disposed = true
    this.compileSeq++
    this.disposeCurrentMaterial()
    this.store.clear()
    this.resolvedGraph = null
    this.graphIndex = null
  }
}
