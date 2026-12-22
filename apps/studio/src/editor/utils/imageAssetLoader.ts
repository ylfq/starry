/**
 * 本地图片贴图文件读取与尺寸缩放工具。
 * 在超出 1024px 或体积超过 750KB 时自动通过离屏 2D Canvas 等比压缩为二进制 `Blob`，
 * 避免 Base64 字符串膨胀并直接交由 `AssetBlobStore`（IndexedDB）持久化。
 */

import type { TextureAssetRecord } from '../../gpu/types'
import { MAX_IMAGE_FILE_BYTES } from '../document/DocumentLimits'

const MAX_UPLOAD_SIDE = 1024
const REENCODE_BYTES_THRESHOLD = 750_000

/** 读取本地图片文件并返回可直接注册到文档的 `TextureAssetRecord`；非法或解码失败时返回 `null`。 */
export async function loadImageAssetFile(file: File): Promise<TextureAssetRecord | null> {
  if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_FILE_BYTES) return null

  const objectUrl = URL.createObjectURL(file)
  let img: HTMLImageElement
  try {
    img = await new Promise<HTMLImageElement>((resolve, reject) => {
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
