/**
 * 离屏纹理渲染、单图 PNG 导出与 WebGPU 硬件单遍多渲染目标（MRT）`.zip` 归档烘焙器。
 * 复用全局共享 `GPUContext` 在多附件离屏 `RenderTarget({ count })` 中单次 Pass 写出全部活跃 MRT 通道并回读打包，零第三方压缩库依赖。
 */

import { RenderTarget, RGBAFormat, UnsignedByteType, type Node } from 'three/webgpu'
import {
  AGGREGATE_OUTPUT_KIND,
  indexResolvedGraph,
  isOutputKind,
  type AggregateNodeDef,
  type GNode,
  type Graph,
  type MaterialDefinitions,
} from '../graph'
import type { GPUContext } from './GPUContext'
import {
  makeExportMaterial,
  makeHardwareMrtBakeMaterial,
  type BakeChannel,
  type MrtBakeTargetSpec,
} from './MaterialFactory'
import type { TextureAssetStore } from './TextureAssetStore'
import type { UniformStore } from './UniformStore'

export interface ExportGraphOptions {
  targetId?: string | undefined
  channel?: BakeChannel | undefined
  assets?: TextureAssetStore | undefined
  envIntensity?: number | undefined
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

function sanitizeFileStem(name: string): string {
  const cleaned = name.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_')
  return cleaned || 'starry_material'
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1800)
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

/**
 * 在离屏 `RenderTarget` 中渲染节点图指定输出或单个 MRT 通道并回读原始 RGBA8 像素数组。
 */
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
  const index = indexResolvedGraph(resolvedGraph)
  const outputNode = resolveExportTarget(resolvedGraph, options?.targetId)

  const usedUniforms = new Set<string>()
  const material = makeExportMaterial(index, outputNode, store, usedUniforms, coordOverride, {
    channel: options?.channel,
    resolution: Math.max(w, h),
    assets: options?.assets,
    envSampler: ctx.samplePmrem,
    materialDefs: options?.materialDefs,
    activeAggregate: options?.activeAggregate,
    aggregateOutputPort: options?.aggregateOutputPort,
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

/** 离屏渲染当前节点图（或指定 MRT 通道）并通过 2D Canvas 编码为 PNG `Blob`。 */
export async function renderGraphBlob(
  ctx: GPUContext,
  store: UniformStore,
  resolvedGraph: Graph,
  width: number,
  height = width,
  seconds = 0,
  coordOverride?: { x: Node<'float'>; y: Node<'float'> },
  options?: ExportGraphOptions,
): Promise<Blob> {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const pixels = await renderGraphPixels(ctx, store, resolvedGraph, w, h, seconds, coordOverride, options)
  return encodePixelsToPngBlob(pixels, w, h)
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
  const blob = await renderGraphBlob(ctx, store, resolvedGraph, size, size, seconds, undefined, options)
  triggerBlobDownload(blob, filename)
}

// ── 零依赖标准 PKZIP (STORE, 无损零二次压缩) 归档打包器 ──────────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 将多份二进制文件封装为标准 UTF-8 `.zip` `Blob`（PNG 本身已为 DEFLATE 压缩流，采用 STORE 模式速度快且无冗余体积）。 */
function buildStoreZip(entries: readonly { name: string; data: Uint8Array }[]): Blob {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const data = entry.data
    const sum = crc32(data)

    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // UTF-8 文件名标志位
    lv.setUint16(8, 0, true) // STORE (0)
    lv.setUint16(10, 0, true)
    lv.setUint16(12, 0x21, true)
    lv.setUint32(14, sum, true)
    lv.setUint32(18, data.byteLength, true)
    lv.setUint32(22, data.byteLength, true)
    lv.setUint16(26, nameBytes.byteLength, true)
    lv.setUint16(28, 0, true)
    localHeader.set(nameBytes, 30)

    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, 0, true)
    cv.setUint16(14, 0x21, true)
    cv.setUint32(16, sum, true)
    cv.setUint32(20, data.byteLength, true)
    cv.setUint32(24, data.byteLength, true)
    cv.setUint16(28, nameBytes.byteLength, true)
    cv.setUint16(30, 0, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, 0, true)
    cv.setUint32(42, offset, true)
    centralHeader.set(nameBytes, 46)

    localParts.push(localHeader, data)
    centralParts.push(centralHeader)
    offset += localHeader.byteLength + data.byteLength
  }

  let centralSize = 0
  for (const part of centralParts) centralSize += part.byteLength

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, 0, true)

  return new Blob([...localParts, ...centralParts, eocd] as BlobPart[], { type: 'application/zip' })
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
  options?: Pick<ExportGraphOptions, 'targetId' | 'assets' | 'envIntensity' | 'materialDefs' | 'aggregates'>,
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
  const index = indexResolvedGraph(resolvedGraph)
  const usedUniforms = new Set<string>()
  const material = makeHardwareMrtBakeMaterial(index, mrtNode, targetsToBake, store, usedUniforms, {
    assets: options?.assets,
    envSampler: ctx.samplePmrem,
    materialDefs: options?.materialDefs,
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
    // 单次 WebGPU 多渲染目标 Pass 同时写出全部 MRT 附件，随后立即恢复时钟避免与实时播放竞态
    ctx.renderToTarget(material, rt, options?.envIntensity)
    store.seconds.value = previousSeconds
    secondsRestored = true

    // 先完成全部 GPU 回读，以便在耗时的 PNG 编码前立即释放多附件 RenderTarget 显存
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
    targets: targetManifest,
    parameters: mrtNode.params,
  }
  files.push({
    name: `${stem}_mrt.json`,
    data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
  })

  const zipBlob = buildStoreZip(files)
  triggerBlobDownload(zipBlob, `${stem}_mrt_${w}px.zip`)
}
