/**
 * 位图贴图资产仓库（共享像素缓冲的内置程序化测试纹理 + IndexedDB `Blob` 托管的用户导入图片资产）。
 * 按 `(assetId, wrapMode, colorSpace)` 维护独立采样配置的 Three.js `Texture` 实例，
 * 支持从 `AssetBlobStore`（内存热缓存 + IndexedDB）异步加载解码并在就绪后唤醒 GPU 表面重绘。
 */

import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  MirroredRepeatWrapping,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  type ColorSpace,
  type Wrapping,
} from 'three/webgpu'
import type { TextureColorSpace, TextureWrapMode } from '../graph'
import { getAssetBlob, peekAssetBlob, putAssetBlob, putAssetDataUrl } from './AssetBlobStore'

/** 存盘于 `DocumentState.assets` 中的单张用户导入位图元数据记录（大体积二进制载荷由 `AssetBlobStore` 托管）。 */
export interface TextureAssetRecord {
  name: string
  width?: number | undefined
  height?: number | undefined
  /** 内容修订号（替换同 ID 资源时递增触发重新解码）。 */
  rev?: number | undefined
  /** 上传瞬态二进制对象（写入文档状态时自动剥离存入 `AssetBlobStore`）。 */
  blob?: Blob | undefined
  /** 仅在导入/导出 `.starry.json` 跨设备归档或旧版 `localStorage` 迁移时携带；内存与撤销栈中不保存。 */
  dataUrl?: string | undefined
}

/** 内置零网络依赖的程序化测试贴图选项清单。 */
export const BUILTIN_TEXTURE_ASSETS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'builtin:checker', label: '内置 · UV 诊断棋盘格' },
  { id: 'builtin:grid', label: '内置 · PBR 标尺网格' },
  { id: 'builtin:brushed', label: '内置 · 金属拉丝纹' },
  { id: 'builtin:weave', label: '内置 · 碳纤经纬编织' },
] as const

const BUILTIN_SIZE = 256

function toThreeWrapping(mode: TextureWrapMode): Wrapping {
  switch (mode) {
    case 'clamp':
      return ClampToEdgeWrapping
    case 'mirror':
      return MirroredRepeatWrapping
    default:
      return RepeatWrapping
  }
}

function toThreeColorSpace(space: TextureColorSpace): ColorSpace {
  return space === 'srgb' ? SRGBColorSpace : LinearSRGBColorSpace
}

/** 生成 256×256 确定性 RGBA8 内置程序化纹理像素缓冲（同一内置贴图的所有采样变体共享单份 `Uint8Array`）。 */
function createBuiltinPixels(id: string, size = BUILTIN_SIZE): Uint8Array {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const v = y / size
    for (let x = 0; x < size; x++) {
      const u = x / size
      const idx = (y * size + x) * 4
      let r = 180
      let g = 186
      let b = 184

      if (id === 'builtin:grid') {
        const majorX = x % 64 === 0 || x % 64 === 63
        const majorY = y % 64 === 0 || y % 64 === 63
        const minorX = x % 16 === 0
        const minorY = y % 16 === 0
        if (majorX || majorY) {
          r = 148
          g = 228
          b = 194
        } else if (minorX || minorY) {
          r = 68
          g = 82
          b = 78
        } else {
          r = 34
          g = 40
          b = 39
        }
      } else if (id === 'builtin:brushed') {
        const rowHash = Math.sin(y * 127.1 + 311.7) * 43758.5453
        const band = rowHash - Math.floor(rowHash)
        const streak =
          0.5 +
          0.24 * (band - 0.5) +
          0.14 * Math.sin(u * Math.PI * 6 + band * 12) +
          0.12 * Math.sin(y * 1.7 + Math.sin(u * Math.PI * 2) * 2.0)
        const c = Math.max(0, Math.min(255, Math.round(streak * 255)))
        r = c
        g = c
        b = Math.min(255, c + 6)
      } else if (id === 'builtin:weave') {
        const cells = 8
        const cu = (u * cells) % 1
        const cv = (v * cells) % 1
        const ix = Math.floor(u * cells)
        const iy = Math.floor(v * cells)
        const warpOver = (ix + iy) % 2 === 0
        const profile = warpOver
          ? Math.sin(cu * Math.PI) * (0.72 + 0.28 * Math.sin(cv * Math.PI))
          : Math.sin(cv * Math.PI) * (0.64 + 0.28 * Math.sin(cu * Math.PI))
        const fiber = 0.06 * Math.sin((warpOver ? cv : cu) * Math.PI * 16)
        const c = Math.max(18, Math.min(245, Math.round((0.16 + 0.72 * profile + fiber) * 255)))
        r = c
        g = c
        b = Math.min(255, c + 10)
      } else {
        const cx = Math.floor(u * 8)
        const cy = Math.floor(v * 8)
        const light = (cx + cy) % 2 === 0
        const base = light ? 214 : 64
        r = Math.min(255, Math.round(base * (0.92 + 0.14 * u)))
        g = Math.min(255, Math.round(base * (0.94 + 0.1 * (1 - v))))
        b = Math.min(255, Math.round(base * (0.94 + 0.12 * v)))
      }

      data[idx] = r
      data[idx + 1] = g
      data[idx + 2] = b
      data[idx + 3] = 255
    }
  }
  return data
}

/** 贴图资产运行时缓存与异步 `Blob` 图片解码器。 */
/** 构造 2×2 灰格 Canvas 占位图像（供尚未完成异步解码的上传纹理构造常规 `Texture` 实例）。 */
function createPlaceholderCanvas(): HTMLCanvasElement | undefined {
  if (typeof document === 'undefined') return undefined
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  const ctx2d = canvas.getContext('2d')
  if (ctx2d) {
    ctx2d.fillStyle = '#a8aeac'
    ctx2d.fillRect(0, 0, 2, 2)
    ctx2d.fillStyle = '#707674'
    ctx2d.fillRect(1, 0, 1, 1)
    ctx2d.fillRect(0, 1, 1, 1)
  }
  return canvas
}

export class TextureAssetStore {
  private readonly builtinPixels = new Map<string, Uint8Array>()
  private readonly records = new Map<string, TextureAssetRecord>()
  private readonly decodedImages = new Map<string, HTMLImageElement>()
  private readonly loadingTokens = new Map<string, number>()
  private readonly variants = new Map<string, Texture>()
  private readonly onReady: () => void
  private tokenSeq = 0

  constructor(onReady: () => void) {
    this.onReady = onReady
  }

  /** 同步当前文档中的用户自定义贴图资产元数据，清理已移除变体并在资源新增/修订时触发异步解码。 */
  syncAssets(assets: Readonly<Record<string, TextureAssetRecord>> | undefined): boolean {
    let changed = false
    const nextIds = new Set(Object.keys(assets ?? {}))

    for (const oldId of [...this.records.keys()]) {
      if (!nextIds.has(oldId)) {
        this.records.delete(oldId)
        this.decodedImages.delete(oldId)
        this.loadingTokens.delete(oldId)
        this.disposeVariantsFor(oldId)
        changed = true
      }
    }

    for (const [id, record] of Object.entries(assets ?? {})) {
      if (record.blob) {
        void putAssetBlob(id, record.blob)
      } else if (record.dataUrl) {
        void putAssetDataUrl(id, record.dataUrl)
      }
      const prev = this.records.get(id)
      const revChanged = (prev?.rev ?? 0) !== (record.rev ?? 0)
      const payloadProvided = record.blob !== undefined || record.dataUrl !== undefined
      if (!prev || revChanged || payloadProvided) {
        this.records.set(id, {
          name: record.name,
          ...(record.width !== undefined ? { width: record.width } : {}),
          ...(record.height !== undefined ? { height: record.height } : {}),
          ...(record.rev !== undefined ? { rev: record.rev } : {}),
        })
        this.decodedImages.delete(id)
        // 清理可能仍在飞行中的旧版解码令牌，确保修订后的新图片不会被静默丢弃
        this.loadingTokens.delete(id)
        void this.decodeFromStore(id)
        changed = true
      } else if (prev.name !== record.name) {
        this.records.set(id, { ...prev, name: record.name })
      }
    }

    return changed
  }

  /** 获取满足特定包裹模式与色彩空间的 Three.js `Texture` 实例（同步返回占位纹理，异步解码完成后原地刷新）。 */
  acquire(assetId: string, wrap: TextureWrapMode, colorSpace: TextureColorSpace): Texture {
    const key = `${assetId}|${wrap}|${colorSpace}`
    const hit = this.variants.get(key)
    if (hit) return hit

    const wrapping = toThreeWrapping(wrap)
    const threeSpace = toThreeColorSpace(colorSpace)

    let tex: Texture
    if (assetId.startsWith('builtin:')) {
      const pixels = this.getOrCreateBuiltinPixels(assetId)
      const variant = new DataTexture(pixels, BUILTIN_SIZE, BUILTIN_SIZE, RGBAFormat, UnsignedByteType)
      variant.wrapS = wrapping
      variant.wrapT = wrapping
      variant.colorSpace = threeSpace
      variant.magFilter = LinearFilter
      variant.minFilter = LinearMipmapLinearFilter
      variant.generateMipmaps = true
      variant.needsUpdate = true
      tex = variant
    } else {
      const decoded = this.decodedImages.get(assetId)
      if (decoded) {
        tex = new Texture(decoded)
        tex.flipY = true
      } else {
        // 使用 2×2 Canvas 占位构造常规 Texture（而非 DataTexture），确保后续原地替换 `tex.image = img` 满足 Three.js 类型契约
        tex = new Texture(createPlaceholderCanvas())
        tex.flipY = true
        if (this.records.has(assetId) || peekAssetBlob(assetId)) {
          void this.decodeFromStore(assetId)
        }
      }
      tex.wrapS = wrapping
      tex.wrapT = wrapping
      tex.colorSpace = threeSpace
      tex.magFilter = LinearFilter
      tex.minFilter = LinearMipmapLinearFilter
      tex.generateMipmaps = true
      tex.needsUpdate = true
    }

    this.variants.set(key, tex)
    return tex
  }

  private getOrCreateBuiltinPixels(id: string): Uint8Array {
    const targetId = BUILTIN_TEXTURE_ASSETS.some(b => b.id === id) ? id : 'builtin:checker'
    let pixels = this.builtinPixels.get(targetId)
    if (!pixels) {
      pixels = createBuiltinPixels(targetId, BUILTIN_SIZE)
      this.builtinPixels.set(targetId, pixels)
    }
    return pixels
  }

  private async decodeFromStore(id: string): Promise<void> {
    if (typeof Image === 'undefined') return
    if (this.loadingTokens.has(id)) return
    const token = ++this.tokenSeq
    this.loadingTokens.set(id, token)

    const blob = await getAssetBlob(id)
    if (this.loadingTokens.get(id) !== token) return
    if (!blob) {
      this.loadingTokens.delete(id)
      return
    }

    const objectUrl = URL.createObjectURL(blob)
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      if (this.loadingTokens.get(id) !== token) return
      this.loadingTokens.delete(id)
      this.decodedImages.set(id, img)
      for (const [variantKey, tex] of this.variants) {
        if (!variantKey.startsWith(id + '|')) continue
        tex.image = img
        tex.flipY = true
        tex.needsUpdate = true
      }
      this.onReady()
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      if (this.loadingTokens.get(id) === token) {
        this.loadingTokens.delete(id)
      }
    }
    img.src = objectUrl
  }

  private disposeVariantsFor(assetId: string): void {
    const prefix = assetId + '|'
    for (const [key, tex] of this.variants) {
      if (key.startsWith(prefix)) {
        tex.dispose()
        this.variants.delete(key)
      }
    }
  }

  /** 设备丢失重建时重新标记所有纹理需要上传 GPU。 */
  markAllNeedsUpdate(): void {
    for (const tex of this.variants.values()) {
      tex.needsUpdate = true
    }
  }

  /** 释放全部 GPU 纹理资源。 */
  dispose(): void {
    for (const tex of this.variants.values()) tex.dispose()
    this.variants.clear()
    this.builtinPixels.clear()
    this.decodedImages.clear()
    this.loadingTokens.clear()
    this.records.clear()
  }
}
