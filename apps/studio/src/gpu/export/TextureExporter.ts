/**
 * 离屏纹理渲染、单图 PNG 导出与 WebGPU 硬件单遍多渲染目标（MRT）`.zip` 归档烘焙器。
 * 复用全局共享 `GPUContext` 在多附件离屏 `RenderTarget({ count })` 中单次 Pass 写出全部活跃 MRT 通道并回读打包。
 */

import { screenUV, sRGBTransferOETF, texture } from 'three/tsl'
import {
  HalfFloatType,
  MeshBasicNodeMaterial,
  RenderTarget,
  RGBAFormat,
  UnsignedByteType,
  type Node,
} from 'three/webgpu'
import {
  AGGREGATE_OUTPUT_KIND,
  hasMaterialShaderAncestor,
  indexResolvedGraph,
  isMaterialShaderKind,
  isOutputKind,
  resolveThumbShapeFromIndex,
  withAggregateInterface,
  withScopedAggregates,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type MaterialDefinitions,
} from '../../graph'
import { downloadBlob, sanitizeFileStem } from '../../utils/download'
import type { TextureAssetStore } from '../assets/TextureAssetStore'
import type { GPUContext } from '../core/GPUContext'
import { applyToneMappingTsl } from '../core/ToneMapping'
import type { UniformStore } from '../core/UniformStore'
import {
  makeExportMaterial,
  makeHardwareMrtBakeMaterial,
  makeSurfaceMaterial,
  type MrtBakeTargetSpec,
} from '../shading/MaterialFactory'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  type BakeChannel,
  type PreviewChannel,
  type PreviewMode,
  type ToneMappingMode,
} from '../types'
import { buildStoreZip } from './zipStore'

/** 离屏纹理烘焙与导出配置项（目标节点、烘焙通道、色调映射与曝光、纹理资产库、环境光强度与聚合上下文）。 */
export interface ExportGraphOptions {
  targetId?: string | undefined
  channel?: BakeChannel | undefined
  assets?: TextureAssetStore | undefined
  envIntensity?: number | undefined
  toneMapping?: ToneMappingMode | undefined
  exposure?: number | undefined
  materialDefs?: MaterialDefinitions | undefined
  aggregates?: readonly AggregateNodeDef[] | undefined
  activeAggregate?: AggregateNodeDef | null | undefined
  aggregateOutputPort?: string | undefined
}

function resolveExportTarget(graph: Graph, targetId?: string): GNode | undefined {
  if (targetId) {
    const found = graph.nodes.find(n => n.id === targetId)
    if (found) return found
  }
  return (
    graph.nodes.find(n => n.kind === 'mrtOutput') ??
    graph.nodes.find(n => n.kind === 'materialOutput') ??
    graph.nodes.find(n => n.kind === AGGREGATE_OUTPUT_KIND) ??
    graph.nodes.find(n => isOutputKind(n.kind))
  )
}

async function encodePixelsToPngBlob(pixels: Uint8ClampedArray, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) throw new Error('无法创建导出画布上下文')
  const imageData = new ImageData(new Uint8ClampedArray(pixels), width, height)
  ctx2d.putImageData(imageData, 0, 0)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('无法生成 PNG 图像'))), 'image/png')
  })
}

async function encodeBlobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

/** 离屏预览截图参数（支持 3D PBR 视窗截图、2D 纹理烘焙及单节点可视化捕获）。 */
export interface CapturePreviewOptions {
  readonly source: '3d' | 'bake' | 'node'
  readonly width: number
  readonly height: number
  readonly seconds: number
  readonly mode?: PreviewMode | undefined
  readonly channel?: PreviewChannel | BakeChannel | undefined
  readonly nodeId?: string | undefined
  readonly targetId?: string | undefined
  readonly envIntensity?: number | undefined
  readonly yaw?: number | undefined
  readonly pitch?: number | undefined
  readonly zoom?: number | undefined
  readonly toneMapping?: ToneMappingMode | undefined
  readonly exposure?: number | undefined
  readonly assets?: TextureAssetStore | undefined
  readonly materialDefs?: MaterialDefinitions | undefined
  readonly aggregates?: readonly AggregateNodeDef[] | undefined
  readonly activeAggregate?: AggregateNodeDef | null | undefined
  readonly aggregateOutputPort?: string | undefined
}

/** 离屏执行 WebGPU 渲染并回传无头 PNG Base64 图像（专供 MCP 视觉审查与调试使用，零影响当前实时画布）。 */
export async function captureGraphPreviewPng(
  ctx: GPUContext,
  store: UniformStore,
  resolvedGraph: Graph,
  options: CapturePreviewOptions,
): Promise<{ readonly base64: string; readonly width: number; readonly height: number }> {
  const renderer = ctx.renderer
  if (!renderer || ctx.status.value !== 'ready') {
    throw new Error('WebGPU 渲染器未就绪，请等待工作室完成渲染器初始化')
  }

  const w = Math.max(128, Math.min(2048, Math.round(options.width)))
  const h = Math.max(128, Math.min(2048, Math.round(options.height)))

  if (options.source === 'bake') {
    const bakeChannel: BakeChannel =
      options.channel === 'mrt1' ||
      options.channel === 'mrt2' ||
      options.channel === 'mrt3' ||
      options.channel === 'aggregate'
        ? options.channel
        : options.activeAggregate
          ? 'aggregate'
          : 'target0'
    const pixels = await renderGraphPixels(ctx, store, resolvedGraph, w, h, options.seconds, undefined, {
      targetId: options.targetId,
      channel: bakeChannel,
      assets: options.assets,
      envIntensity: options.envIntensity,
      toneMapping: options.toneMapping,
      exposure: options.exposure,
      materialDefs: options.materialDefs,
      aggregates: options.aggregates,
      activeAggregate: options.activeAggregate,
      aggregateOutputPort: options.aggregateOutputPort,
    })
    const blob = await encodePixelsToPngBlob(pixels, w, h)
    return { base64: await encodeBlobToBase64(blob), width: w, height: h }
  }

  const usedUniforms = new Set<string>()
  const previewChannel: PreviewChannel =
    options.channel === 'mrt1' ||
    options.channel === 'mrt2' ||
    options.channel === 'mrt3' ||
    options.channel === 'quad'
      ? options.channel
      : 'target0'
  const renderMode: PreviewMode = options.source === 'node' ? 'plane' : (options.mode ?? 'sphere')

  const built = runWithExportAggregates(options.aggregates, options.activeAggregate, () => {
    const idx = indexResolvedGraph(resolvedGraph)
    if (options.source === 'node') {
      const targetNode = options.nodeId ? idx.nodes.get(options.nodeId) : undefined
      if (!targetNode) {
        throw new Error(`节点图内找不到指定节点「${options.nodeId ?? ''}」`)
      }
      const thumbShape = resolveThumbShapeFromIndex(idx, targetNode.id)
      const shadedThumb = Boolean(
        isMaterialShaderKind(targetNode.kind) || hasMaterialShaderAncestor(idx, targetNode.id),
      )
      const surface = makeSurfaceMaterial(idx, targetNode, store, usedUniforms, {
        sphere: false,
        thumbnail: true,
        thumbShape,
        shadedThumb,
        assets: options.assets,
        envSampler: ctx.samplePmrem,
        materialDefs: options.materialDefs,
        activeAggregate: options.activeAggregate,
      })
      return { index: idx, surface }
    }

    const outNode = resolveExportTarget(resolvedGraph, options.targetId)
    const surface = makeSurfaceMaterial(idx, outNode, store, usedUniforms, {
      sphere: true,
      channel: previewChannel,
      assets: options.assets,
      envSampler: ctx.samplePmrem,
      materialDefs: options.materialDefs,
      activeAggregate: options.activeAggregate,
      aggregateOutputPort: options.aggregateOutputPort,
      toneMapping: options.toneMapping,
      exposure: options.exposure,
    })
    return { index: idx, surface }
  })

  const rtHdr = new RenderTarget(w, h, {
    format: RGBAFormat,
    type: HalfFloatType,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
  })
  const rtOut = new RenderTarget(w, h, {
    format: RGBAFormat,
    type: UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  })

  const blitMat = new MeshBasicNodeMaterial()
  blitMat.toneMapped = false
  const sampledRgb = texture(rtHdr.texture, screenUV).rgb as Node<'vec3'>
  const tmMode = options.toneMapping ?? DEFAULT_TONE_MAPPING
  const exposure = clampExposure(options.exposure ?? DEFAULT_EXPOSURE)
  const displayLinear = built.surface.material.toneMapped
    ? applyToneMappingTsl(sampledRgb, tmMode, exposure)
    : sampledRgb
  blitMat.colorNode = (sRGBTransferOETF(displayLinear.max(0)) as Node<'vec3'>).clamp(0, 1)

  const previousSeconds = store.seconds.value
  let secondsRestored = false
  try {
    store.sync(resolvedGraph, built.index.nodes)
    store.syncMaterialUniforms(options.materialDefs?.uniforms)
    store.syncAggregateInputs(options.activeAggregate)
    store.seconds.value = options.seconds
    if (built.surface.sphere) {
      built.surface.sphere.value = renderMode !== 'plane' ? 1 : 0
    }

    ctx.renderSurfaceToTarget(built.surface.material, rtHdr, w, h, renderMode, options.yaw ?? 0, {
      pitch: options.pitch ?? 0.22,
      zoom: options.zoom ?? 1,
      exposure,
      envIntensity: options.envIntensity ?? 1,
      pbrScene: built.surface.pbrScene,
    })
    ctx.renderToTarget(blitMat, rtOut, 1)

    store.seconds.value = previousSeconds
    secondsRestored = true

    const raw = await renderer.readRenderTargetPixelsAsync(rtOut, 0, 0, w, h)
    const pixels = new Uint8ClampedArray(raw.buffer, raw.byteOffset, w * h * 4)
    const blob = await encodePixelsToPngBlob(pixels, w, h)
    return { base64: await encodeBlobToBase64(blob), width: w, height: h }
  } finally {
    if (!secondsRestored) store.seconds.value = previousSeconds
    try {
      rtHdr.dispose()
    } catch {
      /* 忽略设备丢失异常 */
    }
    try {
      rtOut.dispose()
    } catch {
      /* 忽略设备丢失异常 */
    }
    try {
      blitMat.dispose()
    } catch {
      /* 忽略材质释放异常 */
    }
    try {
      built.surface.material.dispose()
    } catch {
      /* 忽略材质释放异常 */
    }
    store.release(usedUniforms)
  }
}

/** 在指定聚合作用域下同步执行构建回调（修复导出独立自定义聚合节点时未绑定 `options.aggregates` 的潜在缺陷）。 */
function runWithExportAggregates<T>(
  aggregates: readonly AggregateNodeDef[] | undefined,
  activeAggregate: AggregateNodeDef | null | undefined,
  fn: () => T,
): T {
  const run = () => (activeAggregate ? withAggregateInterface(activeAggregate, fn) : fn())
  return aggregates !== undefined ? withScopedAggregates(aggregates, run) : run()
}

/** 在离屏 `RenderTarget` 中渲染节点图指定输出或单个 MRT 通道并回读原始 RGBA8 像素数组。 */
export async function renderGraphPixels(
  ctx: GPUContext,
  store: UniformStore,
  resolvedGraph: Graph,
  width: number,
  height = width,
  seconds = 0,
  coordOverride?: { x: Node<'float'>; y: Node<'float'> },
  options?: ExportGraphOptions,
): Promise<Uint8ClampedArray> {
  const renderer = ctx.renderer
  if (!renderer || ctx.status.value !== 'ready') {
    throw new Error('WebGPU 渲染器未就绪')
  }
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const usedUniforms = new Set<string>()
  const { index, material } = runWithExportAggregates(options?.aggregates, options?.activeAggregate, () => {
    const idx = indexResolvedGraph(resolvedGraph)
    const outputNode = resolveExportTarget(resolvedGraph, options?.targetId)
    const mat = makeExportMaterial(idx, outputNode, store, usedUniforms, coordOverride, {
      channel: options?.channel,
      assets: options?.assets,
      envSampler: ctx.samplePmrem,
      materialDefs: options?.materialDefs,
      activeAggregate: options?.activeAggregate,
      aggregateOutputPort: options?.aggregateOutputPort,
      toneMapping: options?.toneMapping,
      exposure: options?.exposure,
    })
    return { index: idx, material: mat }
  })

  const rt = new RenderTarget(w, h, {
    format: RGBAFormat,
    type: UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  })

  const previousSeconds = store.seconds.value
  let secondsRestored = false
  try {
    store.sync(resolvedGraph, index.nodes)
    store.syncMaterialUniforms(options?.materialDefs?.uniforms)
    store.syncAggregateInputs(options?.activeAggregate)
    store.seconds.value = seconds
    ctx.renderToTarget(material, rt, options?.envIntensity)
    store.seconds.value = previousSeconds
    secondsRestored = true
    const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h)
    return new Uint8ClampedArray(raw.buffer, raw.byteOffset, w * h * 4)
  } finally {
    if (!secondsRestored) store.seconds.value = previousSeconds
    try {
      rt.dispose()
    } catch {
      /* 忽略设备丢失时的 RenderTarget 释放异常 */
    }
    try {
      material.dispose()
    } catch {
      /* 忽略材质释放异常 */
    }
    store.release(usedUniforms)
  }
}

/** 生成指定分辨率的 PNG 纹理并触发浏览器文件下载。 */
export async function exportGraphPNG(
  ctx: GPUContext,
  store: UniformStore,
  resolvedGraph: Graph,
  size: number,
  seconds: number,
  filename = 'procedural-texture.png',
  options?: ExportGraphOptions,
): Promise<void> {
  const w = Math.max(1, Math.round(size))
  const pixels = await renderGraphPixels(ctx, store, resolvedGraph, w, w, seconds, undefined, options)
  const blob = await encodePixelsToPngBlob(pixels, w, w)
  downloadBlob(blob, filename)
}

/**
 * 使用原生 WebGPU 多附件 `RenderTarget({ count })` 与 `MRTNode` 在单次渲染 Pass 内烘焙 `mrtOutput` 的全部已连接渲染目标，
 * 按附件索引逐一回读像素并打包为 `<project>_mrt_<size>px.zip` 下载。
 */
export async function exportMrtArchiveZip(
  ctx: GPUContext,
  store: UniformStore,
  resolvedGraph: Graph,
  size: number,
  seconds: number,
  projectName: string,
  options?: Pick<
    ExportGraphOptions,
    'targetId' | 'assets' | 'envIntensity' | 'toneMapping' | 'exposure' | 'materialDefs' | 'aggregates'
  >,
): Promise<void> {
  const renderer = ctx.renderer
  if (!renderer || ctx.status.value !== 'ready') {
    throw new Error('WebGPU 渲染器未就绪')
  }

  const mrtNode =
    (options?.targetId ? resolvedGraph.nodes.find(n => n.id === options.targetId) : undefined) ??
    resolvedGraph.nodes.find(n => n.kind === 'mrtOutput')

  if (!mrtNode || mrtNode.kind !== 'mrtOutput') {
    throw new Error('当前未包含 MRT 材质输出节点，请使用单张 PNG 纹理导出')
  }

  const connected = new Set(resolvedGraph.edges.filter(e => e.to === mrtNode.id).map(e => e.input))
  const toneMapped = mrtNode.params.toneMapped !== false
  const candidates: readonly MrtBakeTargetSpec[] = [
    {
      portKey: 'color',
      mrtName: 'output',
      suffix: 'target0_color',
      space: toneMapped ? 'srgb' : 'linear',
    },
    {
      portKey: 'mrt1',
      mrtName: 'mrt1',
      suffix: 'target1_mrt1',
      space: mrtNode.params.mrt1Space === 'srgb' ? 'srgb' : 'linear',
    },
    {
      portKey: 'mrt2',
      mrtName: 'mrt2',
      suffix: 'target2_mrt2',
      space: mrtNode.params.mrt2Space === 'srgb' ? 'srgb' : 'linear',
    },
    {
      portKey: 'mrt3',
      mrtName: 'mrt3',
      suffix: 'target3_mrt3',
      space: mrtNode.params.mrt3Space === 'srgb' ? 'srgb' : 'linear',
    },
  ]

  const activeTargets = candidates.filter(t => connected.has(t.portKey))
  const targetsToBake = activeTargets.length > 0 ? activeTargets : [candidates[0]!]

  const w = Math.max(1, Math.round(size))
  const h = w
  const usedUniforms = new Set<string>()
  const { index, material } = runWithExportAggregates(options?.aggregates, undefined, () => {
    const idx = indexResolvedGraph(resolvedGraph)
    const mat = makeHardwareMrtBakeMaterial(idx, mrtNode, targetsToBake, store, usedUniforms, {
      assets: options?.assets,
      envSampler: ctx.samplePmrem,
      materialDefs: options?.materialDefs,
      toneMapping: options?.toneMapping,
      exposure: options?.exposure,
    })
    return { index: idx, material: mat }
  })

  const rt = new RenderTarget(w, h, {
    count: targetsToBake.length,
    format: RGBAFormat,
    type: UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  })
  for (let i = 0; i < targetsToBake.length; i++) {
    const tex = rt.textures[i]
    if (tex) tex.name = targetsToBake[i]!.mrtName
  }

  const stem = sanitizeFileStem(projectName)
  const files: { name: string; data: Uint8Array }[] = []
  const targetManifest: Record<string, { index: number; file: string; encoding: string; connected: boolean }> = {}

  const previousSeconds = store.seconds.value
  let secondsRestored = false
  const rawAttachments: { spec: MrtBakeTargetSpec; index: number; pixels: Uint8ClampedArray }[] = []
  try {
    store.sync(resolvedGraph, index.nodes)
    store.syncMaterialUniforms(options?.materialDefs?.uniforms)
    store.seconds.value = seconds
    ctx.renderToTarget(material, rt, options?.envIntensity)
    store.seconds.value = previousSeconds
    secondsRestored = true

    for (let i = 0; i < targetsToBake.length; i++) {
      const spec = targetsToBake[i]!
      const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h, i)
      rawAttachments.push({
        spec,
        index: i,
        pixels: new Uint8ClampedArray(raw.buffer, raw.byteOffset, w * h * 4).slice(),
      })
    }
  } finally {
    if (!secondsRestored) store.seconds.value = previousSeconds
    try {
      rt.dispose()
    } catch {
      /* 忽略设备丢失时的多附件 RenderTarget 释放异常 */
    }
    try {
      material.dispose()
    } catch {
      /* 忽略材质释放异常 */
    }
    store.release(usedUniforms)
  }

  for (const item of rawAttachments) {
    const pngBlob = await encodePixelsToPngBlob(item.pixels, w, h)
    const fileName = `${stem}_${item.spec.suffix}.png`
    targetManifest[item.spec.portKey] = {
      index: item.index,
      file: fileName,
      encoding: item.spec.space,
      connected: connected.has(item.spec.portKey),
    }
    files.push({
      name: fileName,
      data: new Uint8Array(await pngBlob.arrayBuffer()),
    })
  }

  const manifest = {
    generator: 'Starry Studio WebGPU Single-Pass MRT Baker',
    name: projectName,
    resolution: [w, h],
    attachmentCount: targetsToBake.length,
    alphaMode: mrtNode.params.alphaMode ?? 'opaque',
    side: mrtNode.params.side ?? 'front',
    toneMapped,
    toneMapping: options?.toneMapping ?? DEFAULT_TONE_MAPPING,
    exposure: clampExposure(options?.exposure ?? DEFAULT_EXPOSURE),
    targets: targetManifest,
    parameters: mrtNode.params,
  }
  files.push({
    name: `${stem}_mrt.json`,
    data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
  })

  downloadBlob(buildStoreZip(files), `${stem}_mrt_${w}px.zip`)
}
