/**
 * 本地图片贴图文件读取、尺寸缩放与多图纹理数组拼接工具。
 * - 单图导入：在超出 1024px 或体积超过 750KB 时自动通过离屏 2D Canvas 等比压缩为二进制 `Blob`；
 * - 多图导入（用于 `texture2dArray`）：自动将所选多张图片重采样为统一正方形瓦片并横向拼接为单张 PNG 图集 `Blob`，
 *   同时写入 `layers` 元数据，与现有 `AssetBlobStore` 与 `.starry.json` 归档无缝兼容。
 */

import type { TextureAssetRecord } from '../../gpu/types'
import { MAX_IMAGE_FILE_BYTES } from '../document/DocumentLimits'

const MAX_UPLOAD_SIDE = 1024
const REENCODE_BYTES_THRESHOLD = 750_000
const MAX_ARRAY_LAYERS = 16
const ARRAY_TILE_SIDE = 256

async function decodeImageFile(file: File): Promise<HTMLImageElement | null> {
  if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_FILE_BYTES) return null
  const objectUrl = URL.createObjectURL(file)
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('解码图片失败'))
      el.src = objectUrl
    })
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/** 读取本地单张图片文件并返回可直接注册到文档的 `TextureAssetRecord`；非法或解码失败时返回 `null`。 */
export async function loadImageAssetFile(file: File): Promise<TextureAssetRecord | null> {
  const img = await decodeImageFile(file)
  if (!img) return null

  let w = Math.max(1, img.naturalWidth)
  let h = Math.max(1, img.naturalHeight)
  let blob: Blob = file

  if (w > MAX_UPLOAD_SIDE || h > MAX_UPLOAD_SIDE || file.size > REENCODE_BYTES_THRESHOLD) {
    const scale = Math.min(1, MAX_UPLOAD_SIDE / Math.max(w, h))
    w = Math.max(1, Math.round(w * scale))
    h = Math.max(1, Math.round(h * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx2d = canvas.getContext('2d')
    if (ctx2d) {
      ctx2d.drawImage(img, 0, 0, w, h)
      const mime = file.type === 'image/png' ? 'image/png' : 'image/webp'
      const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, 0.9))
      if (encoded) blob = encoded
    }
  }

  return {
    name: file.name.slice(0, 48),
    blob,
    width: w,
    height: h,
  }
}

/**
 * 读取多张本地图片并将其横向拼接为二维纹理数组图集（最多 16 层）；
 * 若仅选中 1 张图片则回退到单图加载（由运行时按纵横比或 2×2 网格自动切层）。
 */
export async function loadMultiImageArrayAsset(files: readonly File[]): Promise<TextureAssetRecord | null> {
  const list = files.slice(0, MAX_ARRAY_LAYERS)
  if (list.length === 0) return null
  if (list.length === 1) return loadImageAssetFile(list[0]!)

  const images: HTMLImageElement[] = []
  for (const file of list) {
    const img = await decodeImageFile(file)
    if (img) images.push(img)
  }
  if (images.length === 0) return null
  if (images.length === 1) return loadImageAssetFile(list[0]!)

  const layers = images.length
  const tileSide = layers > 8 ? 128 : ARRAY_TILE_SIDE
  const canvas = document.createElement('canvas')
  canvas.width = tileSide * layers
  canvas.height = tileSide
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) return null

  for (let i = 0; i < layers; i++) {
    ctx2d.drawImage(images[i]!, i * tileSide, 0, tileSide, tileSide)
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return null

  const stem = list[0]!.name.replace(/\.[^.]+$/, '').slice(0, 32) || 'array'
  return {
    name: `${stem} (${layers}层)`.slice(0, 48),
    blob,
    width: canvas.width,
    height: canvas.height,
    layers,
  }
}
