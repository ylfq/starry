/**
 * 多类型 WebGPU 纹理资产仓库（2D / 立方体 / 3D 体纹理 / 2D 纹理数组）。
 * - 内置零网络、零 DOM 依赖的程序化测试纹理（含 2D 棋盘格/网格/拉丝/编织、立方体棚拍/落日/坐标盒、3D 体积云/晶胞/色彩立方、4 层 2D 纹理数组）；
 * - IndexedDB `Blob` 托管的用户导入图片资产，按目标纹理种类自动执行：
 *   - `texture2d`：常规二维纹理；
 *   - `textureCube`：等距柱状全景图（2:1）或 6:1 横向条带自动重采样投影为 6 面立方体贴图；
 *   - `texture3d`：横向切片条带或方形 N×N 瓦片图集自动切分为 3D 体纹理；
 *   - `texture2dArray`：多图拼接横条（带 `layers`）或 2×2 瓦片图集自动切分为二维纹理数组。
 */

import {
  ClampToEdgeWrapping,
  CubeTexture,
  Data3DTexture,
  DataArrayTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapNearestFilter,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  type ColorSpace,
  type Wrapping,
} from 'three/webgpu'
import type {
  TextureColorSpace,
  TextureFilterMode,
  TextureWrapMode,
  UniformTextureType,
} from '../../graph'
import {
  BUILTIN_3D_TEXTURE_ASSETS,
  BUILTIN_ARRAY_TEXTURE_ASSETS,
  BUILTIN_CUBE_TEXTURE_ASSETS,
  BUILTIN_TEXTURE_ASSETS,
  type TextureAssetRecord,
} from '../types'
import { getAssetBlob, peekAssetBlob, putAssetBlob, putAssetDataUrl } from './AssetBlobStore'

const BUILTIN_2D_SIZE = 256
const BUILTIN_CUBE_SIZE = 128
const BUILTIN_3D_SIZE = 32
const BUILTIN_ARRAY_SIZE = 128
const BUILTIN_ARRAY_LAYERS = 4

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

function applySamplerSettings(
  tex: Texture,
  kind: UniformTextureType,
  wrapping: Wrapping,
  colorSpace: ColorSpace,
  filter: TextureFilterMode,
): void {
  tex.colorSpace = colorSpace
  if (kind !== 'textureCube') {
    tex.wrapS = wrapping
    tex.wrapT = wrapping
  }
  if (kind === 'texture3d') {
    const t3 = tex as Data3DTexture
    t3.wrapR = wrapping
    // WebGPU 渲染管线不支持对 3D 纹理直接硬件生成 mipmap；使用 NearestMipmapNearestFilter 保留硬件采样器绑定
    t3.generateMipmaps = false
    if (filter === 'nearest') {
      t3.magFilter = NearestFilter
      t3.minFilter = NearestMipmapNearestFilter
    } else {
      t3.magFilter = LinearFilter
      t3.minFilter = LinearFilter
    }
  } else {
    tex.generateMipmaps = true
    if (filter === 'nearest') {
      tex.magFilter = NearestFilter
      tex.minFilter = NearestMipmapNearestFilter
    } else {
      tex.magFilter = LinearFilter
      tex.minFilter = LinearMipmapLinearFilter
    }
  }
  tex.needsUpdate = true
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)))
}

/** 生成指定边长的确定性 RGBA8 内置二维程序化纹理像素缓冲。 */
function createBuiltin2DPixels(id: string, size = BUILTIN_2D_SIZE): Uint8Array {
  const data = new Uint8Array(size * size * 4)
  const majorStep = Math.max(16, Math.round(size / 4))
  const minorStep = Math.max(4, Math.round(size / 16))
  for (let y = 0; y < size; y++) {
    const v = y / size
    for (let x = 0; x < size; x++) {
      const u = x / size
      const idx = (y * size + x) * 4
      let r = 180
      let g = 186
      let b = 184

      if (id === 'builtin:grid') {
        const majorX = x % majorStep === 0 || x % majorStep === majorStep - 1
        const majorY = y % majorStep === 0 || y % majorStep === majorStep - 1
        const minorX = x % minorStep === 0
        const minorY = y % minorStep === 0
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
        const c = clampByte(streak)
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
        const c = Math.max(18, Math.min(245, clampByte(0.16 + 0.72 * profile + fiber)))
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

/** 将立方体面编号（0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z）与面内 UV [-1, 1] 映射到单位方向向量。 */
function cubeFaceDirection(face: number, s: number, t: number): [number, number, number] {
  let dx = 0
  let dy = 0
  let dz = 0
  switch (face) {
    case 0: // +X
      dx = 1
      dy = -t
      dz = -s
      break
    case 1: // -X
      dx = -1
      dy = -t
      dz = s
      break
    case 2: // +Y
      dx = s
      dy = 1
      dz = t
      break
    case 3: // -Y
      dx = s
      dy = -1
      dz = -t
      break
    case 4: // +Z
      dx = s
      dy = -t
      dz = 1
      break
    default: // -Z
      dx = -s
      dy = -t
      dz = -1
      break
  }
  const len = Math.hypot(dx, dy, dz) || 1
  return [dx / len, dy / len, dz / len]
}

/** 生成 6 面确定性程序化立方体贴图面像素缓冲（每面 `size×size` RGBA8）。 */
function createBuiltinCubeFaces(id: string, size = BUILTIN_CUBE_SIZE): Uint8Array[] {
  const faceTint: readonly [number, number, number][] = [
    [0.92, 0.36, 0.32], // +X
    [0.24, 0.78, 0.86], // -X
    [0.34, 0.86, 0.54], // +Y
    [0.62, 0.44, 0.92], // -Y
    [0.36, 0.56, 0.96], // +Z
    [0.94, 0.72, 0.28], // -Z
  ]

  const faces: Uint8Array[] = []
  for (let face = 0; face < 6; face++) {
    const data = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size
      const t = v * 2 - 1
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const s = u * 2 - 1
        const [dx, dy, dz] = cubeFaceDirection(face, s, t)
        const idx = (y * size + x) * 4
        let r = 0.2
        let g = 0.22
        let b = 0.26

        if (id === 'builtin:cube:grid') {
          const [tr, tg, tb] = faceTint[face]!
          const border = x < 3 || y < 3 || x >= size - 3 || y >= size - 3
          const gridLine = x % 16 === 0 || y % 16 === 0
          const checker = ((Math.floor(u * 4) + Math.floor(v * 4)) & 1) === 0 ? 0.86 : 0.62
          if (border) {
            r = 0.95
            g = 0.97
            b = 1.0
          } else if (gridLine) {
            r = tr * 0.42
            g = tg * 0.42
            b = tb * 0.42
          } else {
            r = tr * checker
            g = tg * checker
            b = tb * checker
          }
        } else if (id === 'builtin:cube:sunset') {
          const sunDot = Math.max(0, dx * 0.62 + dy * 0.34 + dz * 0.7)
          const horizon = Math.exp(-Math.abs(dy) * 5.2)
          if (dy >= 0) {
            const skyT = Math.pow(dy, 0.55)
            r = 0.14 * skyT + 0.96 * (1 - skyT) * 0.88 + horizon * 0.18
            g = 0.24 * skyT + 0.48 * (1 - skyT) * 0.85 + horizon * 0.14
            b = 0.58 * skyT + 0.34 * (1 - skyT) * 0.75 + horizon * 0.04
          } else {
            const gnd = Math.min(1, -dy * 2.4)
            r = 0.32 * (1 - gnd) + 0.06 * gnd
            g = 0.2 * (1 - gnd) + 0.07 * gnd
            b = 0.22 * (1 - gnd) + 0.1 * gnd
          }
          const sunHalo = Math.pow(sunDot, 16) * 0.65 + Math.pow(sunDot, 180) * 1.4
          r += sunHalo * 1.0
          g += sunHalo * 0.78
          b += sunHalo * 0.42
        } else {
          // builtin:cube:studio
          const up = Math.max(0, dy)
          const down = Math.max(0, -dy)
          const horizon = Math.exp(-Math.abs(dy) * 6.5)
          r = 0.16 + 0.24 * up + 0.08 * horizon - 0.09 * down
          g = 0.18 + 0.28 * up + 0.11 * horizon - 0.1 * down
          b = 0.23 + 0.34 * up + 0.14 * horizon - 0.1 * down

          // 主暖光柔光箱 + 侧冷光柔光箱 + 顶光带
          const keyDot = Math.max(0, dx * 0.56 + dy * 0.68 + dz * 0.48)
          const rimDot = Math.max(0, dx * -0.72 + dy * 0.44 + dz * -0.52)
          const topStrip = dy > 0.74 && Math.abs(dx) < 0.45 && Math.abs(dz) < 0.24 ? 0.52 : 0
          const keyBox = Math.pow(keyDot, 14) * 0.85
          const rimBox = Math.pow(rimDot, 12) * 0.62
          r += keyBox * 1.0 + rimBox * 0.45 + topStrip * 0.9
          g += keyBox * 0.94 + rimBox * 0.82 + topStrip * 0.95
          b += keyBox * 0.82 + rimBox * 1.0 + topStrip * 1.0
        }

        data[idx] = clampByte(r)
        data[idx + 1] = clampByte(g)
        data[idx + 2] = clampByte(b)
        data[idx + 3] = 255
      }
    }
    faces.push(data)
  }
  return faces
}

function hash3Periodic(ix: number, iy: number, iz: number, period: number): number {
  const px = ((ix % period) + period) % period
  const py = ((iy % period) + period) % period
  const pz = ((iz % period) + period) % period
  const h = Math.sin(px * 127.1 + py * 311.7 + pz * 74.7) * 43758.5453123
  return h - Math.floor(h)
}

function valueNoise3DPeriodic(x: number, y: number, z: number, period: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const uz = fz * fz * (3 - 2 * fz)

  const c000 = hash3Periodic(ix, iy, iz, period)
  const c100 = hash3Periodic(ix + 1, iy, iz, period)
  const c010 = hash3Periodic(ix, iy + 1, iz, period)
  const c110 = hash3Periodic(ix + 1, iy + 1, iz, period)
  const c001 = hash3Periodic(ix, iy, iz + 1, period)
  const c101 = hash3Periodic(ix + 1, iy, iz + 1, period)
  const c011 = hash3Periodic(ix, iy + 1, iz + 1, period)
  const c111 = hash3Periodic(ix + 1, iy + 1, iz + 1, period)

  const x00 = c000 + (c100 - c000) * ux
  const x10 = c010 + (c110 - c010) * ux
  const x01 = c001 + (c101 - c001) * ux
  const x11 = c011 + (c111 - c011) * ux
  const y0 = x00 + (x10 - x00) * uy
  const y1 = x01 + (x11 - x01) * uy
  return y0 + (y1 - y0) * uz
}

function worley3DPeriodic(u: number, v: number, w: number, cells: number): [number, number] {
  const px = u * cells
  const py = v * cells
  const pz = w * cells
  const ix = Math.floor(px)
  const iy = Math.floor(py)
  const iz = Math.floor(pz)
  let f1 = 10
  let f2 = 10
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx
        const cy = iy + dy
        const cz = iz + dz
        const ox = hash3Periodic(cx, cy, cz, cells)
        const oy = hash3Periodic(cx + 17, cy + 31, cz + 53, cells)
        const oz = hash3Periodic(cx + 41, cy + 7, cz + 29, cells)
        const d = Math.hypot(cx + ox - px, cy + oy - py, cz + oz - pz)
        if (d < f1) {
          f2 = f1
          f1 = d
        } else if (d < f2) {
          f2 = d
        }
      }
    }
  }
  return [Math.min(1, f1), Math.min(1, f2 - f1)]
}

/** 生成 32×32×32 确定性无缝周期三维体纹理 RGBA8 像素缓冲。 */
function createBuiltin3DPixels(id: string, size = BUILTIN_3D_SIZE): Uint8Array {
  const data = new Uint8Array(size * size * size * 4)
  for (let z = 0; z < size; z++) {
    const w = (z + 0.5) / size
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const idx = ((z * size + y) * size + x) * 4
        let r = u
        let g = v
        let b = w
        let a = 1

        if (id === 'builtin:3d:lut') {
          r = u
          g = v
          b = w
          a = 1
        } else if (id === 'builtin:3d:cells') {
          const [f1, edge] = worley3DPeriodic(u, v, w, 4)
          const inv = Math.max(0, 1 - f1)
          const ridge = Math.exp(-edge * 6.5)
          r = 0.14 + 0.62 * inv + 0.34 * ridge
          g = 0.24 + 0.66 * inv + 0.28 * ridge
          b = 0.42 + 0.56 * inv + 0.16 * ridge
          a = inv
        } else {
          // builtin:3d:clouds — 3 八度周期 3D Value FBM 体积云场
          const n1 = valueNoise3DPeriodic(u * 4, v * 4, w * 4, 4)
          const n2 = valueNoise3DPeriodic(u * 8, v * 8, w * 8, 8)
          const n3 = valueNoise3DPeriodic(u * 16, v * 16, w * 16, 16)
          const fbm = n1 * 0.55 + n2 * 0.3 + n3 * 0.15
          const density = Math.max(0, Math.min(1, (fbm - 0.24) * 1.65))
          r = 0.16 + 0.82 * density
          g = 0.24 + 0.72 * Math.pow(density, 0.9)
          b = 0.42 + 0.58 * Math.pow(density, 0.75)
          a = density
        }

        data[idx] = clampByte(r)
        data[idx + 1] = clampByte(g)
        data[idx + 2] = clampByte(b)
        data[idx + 3] = clampByte(a)
      }
    }
  }
  return data
}

/** 生成 4 层二维纹理数组 RGBA8 连续像素缓冲（`size × size × layers`）。 */
function createBuiltinArrayPixels(id: string, size = BUILTIN_ARRAY_SIZE): Uint8Array {
  const layerBytes = size * size * 4
  const total = new Uint8Array(layerBytes * BUILTIN_ARRAY_LAYERS)

  if (id === 'builtin:array:shapes') {
    for (let layer = 0; layer < BUILTIN_ARRAY_LAYERS; layer++) {
      const offset = layer * layerBytes
      for (let y = 0; y < size; y++) {
        const v = (y + 0.5) / size
        for (let x = 0; x < size; x++) {
          const u = (x + 0.5) / size
          const idx = offset + (y * size + x) * 4
          let r = 0.12
          let g = 0.15
          let b = 0.2
          if (layer === 0) {
            // 同心圆环
            const d = Math.hypot(u - 0.5, v - 0.5)
            const ring = 0.5 + 0.5 * Math.cos(d * Math.PI * 16)
            r = 0.18 + 0.74 * ring
            g = 0.54 + 0.4 * ring
            b = 0.86 + 0.12 * ring
          } else if (layer === 1) {
            // 菱形格
            const du = Math.abs(((u * 6) % 1) - 0.5)
            const dv = Math.abs(((v * 6) % 1) - 0.5)
            const diamond = du + dv < 0.36 ? 1 : 0.15
            r = 0.92 * diamond
            g = 0.62 * diamond + 0.08
            b = 0.24 * diamond + 0.1
          } else if (layer === 2) {
            // 斜向条纹
            const stripe = Math.floor((u + v) * 10) % 2 === 0 ? 1 : 0.2
            r = 0.28 * stripe + 0.06
            g = 0.84 * stripe + 0.08
            b = 0.56 * stripe + 0.1
          } else {
            // 波点矩阵
            const gu = ((u * 6) % 1) - 0.5
            const gv = ((v * 6) % 1) - 0.5
            const dot = Math.hypot(gu, gv) < 0.26 ? 1 : 0.12
            r = 0.82 * dot + 0.1
            g = 0.38 * dot + 0.08
            b = 0.88 * dot + 0.14
          }
          total[idx] = clampByte(r)
          total[idx + 1] = clampByte(g)
          total[idx + 2] = clampByte(b)
          total[idx + 3] = 255
        }
      }
    }
    return total
  }

  // builtin:array:materials — 复用 4 种内置二维材质图样
  const layerIds = ['builtin:checker', 'builtin:grid', 'builtin:brushed', 'builtin:weave']
  for (let i = 0; i < layerIds.length; i++) {
    total.set(createBuiltin2DPixels(layerIds[i]!, size), i * layerBytes)
  }
  return total
}

/** 将已解码图像通过离屏 2D Canvas 读出 RGBA 像素。 */
function readImagePixels(img: HTMLImageElement, targetW: number, targetH: number): Uint8ClampedArray | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = targetW
  canvas.height = targetH
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx2d) return null
  ctx2d.drawImage(img, 0, 0, targetW, targetH)
  return ctx2d.getImageData(0, 0, targetW, targetH).data
}

/** 将等距柱状全景图（或 6:1 横向立方体条带）转换为 6 面 `DataTexture`。 */
function convertImageToCubeFaces(img: HTMLImageElement, faceSize = BUILTIN_CUBE_SIZE): DataTexture[] | null {
  const natW = Math.max(1, img.naturalWidth || img.width)
  const natH = Math.max(1, img.naturalHeight || img.height)

  // 检测 6:1 横向 6 面条带
  if (natW >= natH * 5.2) {
    const srcW = faceSize * 6
    const srcH = faceSize
    const src = readImagePixels(img, srcW, srcH)
    if (!src) return null
    const faces: DataTexture[] = []
    for (let f = 0; f < 6; f++) {
      const out = new Uint8Array(faceSize * faceSize * 4)
      for (let y = 0; y < faceSize; y++) {
        const srcRow = (y * srcW + f * faceSize) * 4
        const dstRow = y * faceSize * 4
        out.set(src.subarray(srcRow, srcRow + faceSize * 4), dstRow)
      }
      const dt = new DataTexture(out, faceSize, faceSize, RGBAFormat, UnsignedByteType)
      dt.needsUpdate = true
      faces.push(dt)
    }
    return faces
  }

  // 默认按等距柱状全景图（Equirectangular）双线性投影至 6 面
  const srcW = Math.min(1024, Math.max(faceSize * 2, natW))
  const srcH = Math.min(512, Math.max(faceSize, natH))
  const src = readImagePixels(img, srcW, srcH)
  if (!src) return null

  const faces: DataTexture[] = []
  for (let f = 0; f < 6; f++) {
    const out = new Uint8Array(faceSize * faceSize * 4)
    for (let y = 0; y < faceSize; y++) {
      const t = ((y + 0.5) / faceSize) * 2 - 1
      for (let x = 0; x < faceSize; x++) {
        const s = ((x + 0.5) / faceSize) * 2 - 1
        const [dx, dy, dz] = cubeFaceDirection(f, s, t)
        const phi = Math.atan2(dz, dx)
        const theta = Math.acos(Math.max(-1, Math.min(1, dy)))
        const eu = ((phi / (Math.PI * 2)) % 1 + 1) % 1
        const ev = theta / Math.PI
        const fx = eu * (srcW - 1)
        const fy = ev * (srcH - 1)
        const x0 = Math.floor(fx)
        const y0 = Math.floor(fy)
        const x1 = (x0 + 1) % srcW
        const y1 = Math.min(srcH - 1, y0 + 1)
        const wx = fx - x0
        const wy = fy - y0
        const i00 = (y0 * srcW + x0) * 4
        const i10 = (y0 * srcW + x1) * 4
        const i01 = (y1 * srcW + x0) * 4
        const i11 = (y1 * srcW + x1) * 4
        const dst = (y * faceSize + x) * 4
        for (let c = 0; c < 4; c++) {
          const top = src[i00 + c]! * (1 - wx) + src[i10 + c]! * wx
          const bot = src[i01 + c]! * (1 - wx) + src[i11 + c]! * wx
          out[dst + c] = Math.round(top * (1 - wy) + bot * wy)
        }
      }
    }
    const dt = new DataTexture(out, faceSize, faceSize, RGBAFormat, UnsignedByteType)
    dt.needsUpdate = true
    faces.push(dt)
  }
  return faces
}

/** 将上传图集（横向切片条或 N×N 瓦片网格）切分为 3D 体纹理或 2D 纹理数组的紧凑像素缓冲。 */
function sliceImageToLayers(
  img: HTMLImageElement,
  kind: 'texture3d' | 'texture2dArray',
  layerHint?: number,
): { data: Uint8Array; width: number; height: number; depth: number } | null {
  const natW = Math.max(1, img.naturalWidth || img.width)
  const natH = Math.max(1, img.naturalHeight || img.height)

  const tileSize = kind === 'texture3d' ? BUILTIN_3D_SIZE : BUILTIN_ARRAY_SIZE
  let cols = 1
  let rows = 1
  let depth = 1

  if (layerHint !== undefined && Number.isInteger(layerHint) && layerHint >= 1 && layerHint <= 64) {
    depth = layerHint
    if (natW >= natH * 1.5) {
      cols = depth
      rows = 1
    } else {
      cols = Math.max(1, Math.ceil(Math.sqrt(depth)))
      rows = Math.max(1, Math.ceil(depth / cols))
    }
  } else if (natW >= natH * 1.8) {
    cols = Math.max(2, Math.min(kind === 'texture3d' ? 32 : 16, Math.round(natW / natH)))
    rows = 1
    depth = cols
  } else {
    cols = kind === 'texture3d' ? 4 : 2
    rows = kind === 'texture3d' ? 4 : 2
    depth = cols * rows
  }

  const atlasW = cols * tileSize
  const atlasH = rows * tileSize
  const src = readImagePixels(img, atlasW, atlasH)
  if (!src) return null

  const layerBytes = tileSize * tileSize * 4
  const out = new Uint8Array(layerBytes * depth)
  for (let layer = 0; layer < depth; layer++) {
    const cx = layer % cols
    const cy = Math.floor(layer / cols)
    const dstOffset = layer * layerBytes
    for (let y = 0; y < tileSize; y++) {
      // 翻转为 WebGPU/Three.js 左下原点 UV 约定
      const srcY = cy * tileSize + (tileSize - 1 - y)
      const srcRow = (srcY * atlasW + cx * tileSize) * 4
      const dstRow = dstOffset + y * tileSize * 4
      out.set(src.subarray(srcRow, srcRow + tileSize * 4), dstRow)
    }
  }

  return { data: out, width: tileSize, height: tileSize, depth }
}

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

/** 贴图资产运行时缓存与异步 `Blob` 图片解码器（支持 2D / 立方体 / 3D / 2D 数组）。 */
export class TextureAssetStore {
  private readonly builtin2DPixels = new Map<string, Uint8Array>()
  private readonly builtinCubeFaces = new Map<string, Uint8Array[]>()
  private readonly builtin3DPixels = new Map<string, Uint8Array>()
  private readonly builtinArrayPixels = new Map<string, Uint8Array>()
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
      const layersChanged = prev?.layers !== record.layers
      const flipYChanged = (prev?.flipY ?? true) !== (record.flipY ?? true)
      const payloadProvided = record.blob !== undefined || record.dataUrl !== undefined
      if (!prev || revChanged || layersChanged || payloadProvided) {
        this.records.set(id, {
          name: record.name,
          ...(record.width !== undefined ? { width: record.width } : {}),
          ...(record.height !== undefined ? { height: record.height } : {}),
          ...(record.layers !== undefined ? { layers: record.layers } : {}),
          ...(record.flipY !== undefined ? { flipY: record.flipY } : {}),
          ...(record.rev !== undefined ? { rev: record.rev } : {}),
        })
        this.decodedImages.delete(id)
        this.loadingTokens.delete(id)
        void this.decodeFromStore(id)
        changed = true
      } else if (flipYChanged || prev.name !== record.name) {
        const { flipY: _oldFlipY, ...restPrev } = prev
        this.records.set(id, {
          ...restPrev,
          name: record.name,
          ...(record.flipY !== undefined ? { flipY: record.flipY } : {}),
        })
        if (flipYChanged) {
          const nextFlipY = record.flipY ?? true
          for (const [variantKey, tex] of this.variants) {
            const parts = variantKey.split('|')
            if (parts[0] === 'texture2d' && parts[1] === id) {
              tex.flipY = nextFlipY
              tex.needsUpdate = true
            }
          }
          changed = true
        }
      }
    }

    return changed
  }

  /**
   * 获取满足指定纹理种类、包裹模式、色彩空间与过滤模式的 Three.js `Texture` 实例。
   * 对用户上传图片同步返回占位纹理，异步解码完成后原地刷新并唤醒渲染。
   */
  acquire(
    assetId: string,
    wrap: TextureWrapMode,
    colorSpace: TextureColorSpace,
    kind: UniformTextureType = 'texture2d',
    filter: TextureFilterMode = 'linear',
  ): Texture {
    const key = `${kind}|${assetId}|${wrap}|${colorSpace}|${filter}`
    const hit = this.variants.get(key)
    if (hit) return hit

    const wrapping = toThreeWrapping(wrap)
    const threeSpace = toThreeColorSpace(colorSpace)
    const decoded = assetId.startsWith('builtin:') ? undefined : this.decodedImages.get(assetId)
    const record = this.records.get(assetId)

    let tex: Texture
    if (kind === 'textureCube') {
      tex = this.createCubeTexture(assetId, decoded)
    } else if (kind === 'texture3d') {
      tex = this.create3DTexture(assetId, decoded, record?.layers)
    } else if (kind === 'texture2dArray') {
      tex = this.createArrayTexture(assetId, decoded, record?.layers)
    } else {
      tex = this.create2DTexture(assetId, decoded)
    }

    if (!assetId.startsWith('builtin:') && !decoded && (this.records.has(assetId) || peekAssetBlob(assetId))) {
      void this.decodeFromStore(assetId)
    }

    applySamplerSettings(tex, kind, wrapping, threeSpace, filter)
    this.variants.set(key, tex)
    return tex
  }

  private create2DTexture(assetId: string, decoded?: HTMLImageElement): Texture {
    if (assetId.startsWith('builtin:')) {
      const pixels = this.getOrCreateBuiltin2DPixels(assetId)
      return new DataTexture(pixels, BUILTIN_2D_SIZE, BUILTIN_2D_SIZE, RGBAFormat, UnsignedByteType)
    }
    const tex = new Texture(decoded ?? createPlaceholderCanvas())
    tex.flipY = this.records.get(assetId)?.flipY ?? true
    return tex
  }

  private createCubeTexture(assetId: string, decoded?: HTMLImageElement): CubeTexture {
    const converted = decoded ? convertImageToCubeFaces(decoded, BUILTIN_CUBE_SIZE) : null
    const faceTextures =
      converted ??
      this.getOrCreateBuiltinCubeFaces(assetId).map(pixels => {
        const dt = new DataTexture(pixels, BUILTIN_CUBE_SIZE, BUILTIN_CUBE_SIZE, RGBAFormat, UnsignedByteType)
        dt.needsUpdate = true
        return dt
      })
    const cube = new CubeTexture(faceTextures)
    cube.flipY = false
    return cube
  }

  private create3DTexture(assetId: string, decoded?: HTMLImageElement, layerHint?: number): Data3DTexture {
    const sliced = decoded ? sliceImageToLayers(decoded, 'texture3d', layerHint) : null
    if (sliced) {
      return new Data3DTexture(sliced.data, sliced.width, sliced.height, sliced.depth)
    }
    const pixels = this.getOrCreateBuiltin3DPixels(assetId)
    const tex = new Data3DTexture(pixels, BUILTIN_3D_SIZE, BUILTIN_3D_SIZE, BUILTIN_3D_SIZE)
    tex.format = RGBAFormat
    tex.type = UnsignedByteType
    return tex
  }

  private createArrayTexture(assetId: string, decoded?: HTMLImageElement, layerHint?: number): DataArrayTexture {
    const sliced = decoded ? sliceImageToLayers(decoded, 'texture2dArray', layerHint) : null
    if (sliced) {
      return new DataArrayTexture(sliced.data, sliced.width, sliced.height, sliced.depth)
    }
    const pixels = this.getOrCreateBuiltinArrayPixels(assetId)
    const tex = new DataArrayTexture(pixels, BUILTIN_ARRAY_SIZE, BUILTIN_ARRAY_SIZE, BUILTIN_ARRAY_LAYERS)
    tex.format = RGBAFormat
    tex.type = UnsignedByteType
    return tex
  }

  private getOrCreateBuiltin2DPixels(id: string): Uint8Array {
    const targetId = BUILTIN_TEXTURE_ASSETS.some(b => b.id === id) ? id : 'builtin:checker'
    let pixels = this.builtin2DPixels.get(targetId)
    if (!pixels) {
      pixels = createBuiltin2DPixels(targetId, BUILTIN_2D_SIZE)
      this.builtin2DPixels.set(targetId, pixels)
    }
    return pixels
  }

  private getOrCreateBuiltinCubeFaces(id: string): Uint8Array[] {
    const targetId = BUILTIN_CUBE_TEXTURE_ASSETS.some(b => b.id === id) ? id : 'builtin:cube:studio'
    let faces = this.builtinCubeFaces.get(targetId)
    if (!faces) {
      faces = createBuiltinCubeFaces(targetId, BUILTIN_CUBE_SIZE)
      this.builtinCubeFaces.set(targetId, faces)
    }
    return faces
  }

  private getOrCreateBuiltin3DPixels(id: string): Uint8Array {
    const targetId = BUILTIN_3D_TEXTURE_ASSETS.some(b => b.id === id) ? id : 'builtin:3d:clouds'
    let pixels = this.builtin3DPixels.get(targetId)
    if (!pixels) {
      pixels = createBuiltin3DPixels(targetId, BUILTIN_3D_SIZE)
      this.builtin3DPixels.set(targetId, pixels)
    }
    return pixels
  }

  private getOrCreateBuiltinArrayPixels(id: string): Uint8Array {
    const targetId = BUILTIN_ARRAY_TEXTURE_ASSETS.some(b => b.id === id) ? id : 'builtin:array:materials'
    let pixels = this.builtinArrayPixels.get(targetId)
    if (!pixels) {
      pixels = createBuiltinArrayPixels(targetId, BUILTIN_ARRAY_SIZE)
      this.builtinArrayPixels.set(targetId, pixels)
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
      const layerHint = this.records.get(id)?.layers

      for (const [variantKey, tex] of this.variants) {
        const parts = variantKey.split('|')
        if (parts[1] !== id) continue
        const kind = parts[0] as UniformTextureType
        if (kind === 'texture2d') {
          tex.image = img
          tex.flipY = this.records.get(id)?.flipY ?? true
          tex.needsUpdate = true
        } else if (kind === 'textureCube') {
          const faces = convertImageToCubeFaces(img, BUILTIN_CUBE_SIZE)
          if (faces) {
            ;(tex as CubeTexture).images = faces
            tex.flipY = false
            tex.needsUpdate = true
          }
        } else if (kind === 'texture3d') {
          const sliced = sliceImageToLayers(img, 'texture3d', layerHint)
          if (sliced) {
            ;(tex as Data3DTexture).image = sliced
            tex.needsUpdate = true
          }
        } else if (kind === 'texture2dArray') {
          const sliced = sliceImageToLayers(img, 'texture2dArray', layerHint)
          if (sliced) {
            ;(tex as DataArrayTexture).image = sliced
            tex.needsUpdate = true
          }
        }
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
    const marker = `|${assetId}|`
    for (const [key, tex] of this.variants) {
      if (key.includes(marker)) {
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
    this.builtin2DPixels.clear()
    this.builtinCubeFaces.clear()
    this.builtin3DPixels.clear()
    this.builtinArrayPixels.clear()
    this.loadingTokens.clear()
    this.records.clear()
  }
}
