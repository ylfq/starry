<script setup lang="ts">
/**
 * 繁星（Starry）「星座星河」彩蛋叠加渲染层。
 *
 * 美学与性能设计：
 * - 画面中**仅存在对应真实节点的恒星**（不添加任何非节点假星），节点之间采用经典星座图留白直线；
 * - 首次进入时离屏预烘焙：
 *   1. 高清光学恒星贴图（物理幂律光学大气晕 + 针尖炽白星核 + 指数渐细尖端衍射星芒，彻底摒弃硬线条）；
 *   2. 丝绸状程序化 FBM 气态星云云带贴图（沿节点 PCA 主轴与高密度簇群自然流淌，零泥泞灰雾）；
 * - 正常编辑态（`progress <= 0.005`）完全休眠卸载，0 CPU/GPU/内存占用；激活态每帧 < 0.3ms。
 */

import type { NodeRenderMeta, Point } from '@starry/node-canvas'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  PALETTE_COUNT,
  STAR_PALETTE,
  buildGalaxyField,
  computeStarZoomScale,
  type GalaxyField,
  type GalaxyStar,
} from '../editor/canvas/galaxyField'
import type { Graph } from '../graph'

const props = defineProps<{
  graph: Graph
  metaById: ReadonlyMap<string, NodeRenderMeta>
  bounds: { readonly width: number; readonly height: number }
  offset: Point
  zoom: number
  /** 星河过渡进度（`0` = 纯编辑态，`1` = 完整星河态）。 */
  progress: number
  selected: string
  selectedIds: ReadonlySet<string>
}>()

const emit = defineEmits<{
  select: [id: string]
  'clear-selection': []
  'focus-star': [worldPt: Point]
  'exit-galaxy': []
}>()

const canvasEl = ref<HTMLCanvasElement>()
const hoveredStarId = ref<string | null>(null)
const hoveredScreen = ref<Point>({ x: 0, y: 0 })

const isVisible = computed(() => props.progress > 0.005)
const isInteractive = computed(() => props.progress > 0.6)

const field = computed<GalaxyField | null>(() => {
  if (!isVisible.value) return null
  return buildGalaxyField(props.graph, props.metaById)
})

const hoveredStar = computed<GalaxyStar | null>(() => {
  if (!hoveredStarId.value || !field.value) return null
  return field.value.stars.find(s => s.id === hoveredStarId.value) ?? null
})

// ── 离屏按需预烘焙资源（仅烘焙当前节点图实际用到的色相，永久复用） ──
interface StarSpriteSet {
  /** 一等亮星（256×256：凹菱星体 + 细长渐尖 4 主芒 + 45° 次芒 + 微弱光学艾里环）。 */
  readonly major: (HTMLCanvasElement | undefined)[]
  /** 二/三等恒星（192×192：锐利星核 + 凹四角星芒轮廓 + 精致 4 主芒 + 45° 微芒 + 色温光环）。 */
  readonly minor: (HTMLCanvasElement | undefined)[]
  /** 局部节点星云染雾（128×128：柔和丝雾云团）。 */
  readonly clusterMist: (HTMLCanvasElement | undefined)[]
  /** 沿节点分布 PCA 主轴渲染的 FBM 气态银河丝带（512×256）。 */
  readonly galaxyRibbon: HTMLCanvasElement
}

let spriteCache: StarSpriteSet | null = null

function parseHexRgb(hex: string): readonly [number, number, number] {
  const v = parseInt(hex.replace('#', ''), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

const PALETTE_GLOW_RGB: readonly (readonly [number, number, number])[] = STAR_PALETTE.map(p =>
  parseHexRgb(p.glow),
)

function rgba(rgb: readonly [number, number, number], a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`
}

/**
 * 逐像素渲染单张物理光学恒星 Sprite（仅按实际用到的色相懒烘焙一次）：
 * - 星核紧致炽白，外接四尖凹菱形（Astroid）星体轮廓，彻底避免小星退化为单调白圆点；
 * - 主衍射星芒采用抗锯齿渐尖衰减，辅以轻柔 45° 八面晶芒与微弱色温艾里衍射环；
 * - 光晕遵循光学幂律衰减并做边缘柔切，自然隐入深空无硬边界。
 */
function bakeOpticalStarSprite(
  size: number,
  coreHex: string,
  glowHex: string,
  tintHex: string,
  hasMajorSpikes: boolean,
): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')
  if (!ctx) return c

  const img = ctx.createImageData(size, size)
  const data = img.data
  const half = size * 0.5
  const invHalf = 1 / half

  const [cr, cg, cb] = parseHexRgb(coreHex)
  const [gr, gg, gb] = parseHexRgb(glowHex)
  const [tr, tg, tb] = parseHexRgb(tintHex)

  // 光学参数（归一化半径 0..1）：极细针尖炽白核 + 清晰四尖凹菱星形 + 细腻八面晶芒，防止中心过曝糊成圆点
  const coreSigma = hasMajorSpikes ? 0.025 : 0.024
  const diamondScale = hasMajorSpikes ? 0.13 : 0.125
  const diamondStrength = hasMajorSpikes ? 1.05 : 1.0
  const haloScale = hasMajorSpikes ? 0.13 : 0.115
  const haloAmp = hasMajorSpikes ? 0.44 : 0.3
  const spikeLen = hasMajorSpikes ? 0.98 : 0.88
  const spikeBaseWidth = hasMajorSpikes ? 0.02 : 0.022
  const spikeMinWidth = hasMajorSpikes ? 0.0042 : 0.0048
  const spikeDecay = hasMajorSpikes ? 2.15 : 2.5
  const spikeStrength = hasMajorSpikes ? 1.25 : 1.08
  const diagLen = hasMajorSpikes ? 0.52 : 0.42
  const diagDecay = hasMajorSpikes ? 4.0 : 4.4
  const diagStrength = hasMajorSpikes ? 0.54 : 0.46
  const airyRadius = hasMajorSpikes ? 0.24 : 0.27
  const airyStrength = hasMajorSpikes ? 0.13 : 0.12

  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5 - half) * invHalf
    const ay = Math.abs(ny)
    const sqrtAy = Math.sqrt(ay)
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5 - half) * invHalf
      const ax = Math.abs(nx)
      const r2 = nx * nx + ny * ny
      if (r2 >= 1) continue
      const r = Math.sqrt(r2)
      // 边缘柔切窗口，确保贴图四边像素严格归零无方框感
      const edgeWin = 1 - r
      const smoothWin = edgeWin * edgeWin * (3 - 2 * edgeWin)

      // 1. 极细针尖炽白星核（保持微小锐利亮点，避免过曝成白圆饼）
      const core = Math.exp(-r2 / (2 * coreSigma * coreSigma))

      // 2. 四尖凹菱形（Astroid）光学星体：45° 方向迅速内收，勾勒鲜明的 ✦ 星形结构
      const aSqrt = Math.sqrt(ax) + sqrtAy
      const aDist = aSqrt * aSqrt
      const diamond = diamondStrength * Math.exp(-aDist / diamondScale) * smoothWin

      // 3. 克制的幂律大气色晕 + 纤细色温艾里衍射环（提供精致望远镜光学质感）
      const haloNorm = r / haloScale
      const halo = (haloAmp / Math.pow(1 + haloNorm * haloNorm, 1.95)) * smoothWin
      const ringDelta = (r - airyRadius) / 0.028
      const airyRing = airyStrength * Math.exp(-ringDelta * ringDelta) * smoothWin

      // 4. 高对比渐尖主星芒（根部与凹菱平滑衔接，向外急速收细成针尖）
      let spike = 0
      if (r < spikeLen) {
        const taperX = 1 - ax / spikeLen
        if (taperX > 0) {
          const wX = Math.max(spikeMinWidth, spikeBaseWidth * Math.pow(taperX, 2.3))
          const alongX = Math.exp(-ax * spikeDecay) * taperX
          const acrossX = Math.exp(-(ay / wX) * (ay / wX))
          spike += alongX * acrossX
        }
        const taperY = 1 - ay / spikeLen
        if (taperY > 0) {
          const wY = Math.max(spikeMinWidth, spikeBaseWidth * Math.pow(taperY, 2.3))
          const alongY = Math.exp(-ay * spikeDecay) * taperY
          const acrossY = Math.exp(-(ax / wY) * (ax / wY))
          spike += alongY * acrossY
        }
      }

      // 5. 45° 纤细次衍射晶芒（大小星均呈现 4 主芒 + 4 短晶芒的精致星体细节）
      let diag = 0
      if (r < diagLen) {
        const d1 = Math.abs(nx + ny) * 0.70710678
        const d2 = Math.abs(nx - ny) * 0.70710678
        const t1 = 1 - d2 / diagLen
        if (t1 > 0) {
          const wd = Math.max(0.0042, 0.012 * t1 * t1)
          diag += Math.exp(-d2 * diagDecay) * t1 * Math.exp(-(d1 / wd) * (d1 / wd))
        }
        const t2 = 1 - d1 / diagLen
        if (t2 > 0) {
          const wd = Math.max(0.0042, 0.012 * t2 * t2)
          diag += Math.exp(-d1 * diagDecay) * t2 * Math.exp(-(d2 / wd) * (d2 / wd))
        }
      }

      const sp = spike * spikeStrength + diag * diagStrength
      const energy = core * 1.4 + diamond * 0.85 + sp * 0.95 + halo + airyRing
      if (energy < 0.003) continue

      // 物理色谱分离：仅针尖星核与内脊呈炽白，凹菱边缘、星芒尖端与艾里环保留饱满星光色温，避免白核膨胀
      const hotWhite = Math.min(1, core * 1.05 + diamond * 0.28 + spike * 0.24)
      const glowPart = diamond * 0.65 + sp * 0.8 + halo * 0.9 + airyRing * 0.45
      const tintPart = halo * 0.65 + airyRing * 1.35 + sp * 0.35 + diag * 0.45
      const colSum = hotWhite + glowPart + tintPart + 1e-5
      const rCol = (cr * hotWhite + gr * glowPart + tr * tintPart) / colSum
      const gCol = (cg * hotWhite + gg * glowPart + tg * tintPart) / colSum
      const bCol = (cb * hotWhite + gb * glowPart + tb * tintPart) / colSum
      // 柔和指数色调映射，既通透明亮又不剪切掉凹菱与星芒的精细明暗梯度
      const alpha = Math.min(1, 1 - Math.exp(-energy * 1.28))

      const idx = (py * size + px) * 4
      data[idx] = Math.round(rCol)
      data[idx + 1] = Math.round(gCol)
      data[idx + 2] = Math.round(bCol)
      data[idx + 3] = Math.round(alpha * 255)
    }
  }

  ctx.putImageData(img, 0, 0)
  return c
}

/** 轻量 2D 值噪声，用于一次性离线烘焙丝绸气态星河云带纹理。 */
function hash2(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)
  n = (n ^ (n >>> 13)) * 1274126177
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

function smoothNoise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const a = hash2(ix, iy, seed)
  const b = hash2(ix + 1, iy, seed)
  const c = hash2(ix, iy + 1, seed)
  const d = hash2(ix + 1, iy + 1, seed)
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

function fbm2(x: number, y: number, seed: number): number {
  let val = 0
  let amp = 0.52
  let freq = 1
  for (let o = 0; o < 4; o++) {
    val += amp * smoothNoise2(x * freq, y * freq, seed + o * 17)
    freq *= 2.04
    amp *= 0.48
  }
  return val
}

/**
 * 离屏烘焙丝绸状 FBM 气态银河云带（在纵横比补偿的低分网格计算后平滑拉伸至 512×256，仅耗时 ~4ms）：
 * 沿主轴方向提高噪声采样频率以抵消银河长宽比拉伸，呈现出自然翻涌的星云云团与暗尘裂隙（Great Rift）。
 */
function bakeGalaxyRibbonTexture(): HTMLCanvasElement {
  const gw = 200
  const gh = 100
  const low = document.createElement('canvas')
  low.width = gw
  low.height = gh
  const lctx = low.getContext('2d')!
  const img = lctx.createImageData(gw, gh)
  const data = img.data

  for (let py = 0; py < gh; py++) {
    const v = (py + 0.5) / gh * 2 - 1 // -1..1（跨银河带方向）
    for (let px = 0; px < gw; px++) {
      const u = (px + 0.5) / gw * 2 - 1 // -1..1（沿银河主轴方向）
      const r2 = u * u + v * v
      if (r2 >= 1) continue

      // 沿银河主轴微弧弯曲与柔和椭圆包络
      const wave = 0.13 * Math.sin(u * 2.5 + 0.4)
      const dv = v - wave
      const envAlong = Math.pow(Math.max(0, 1 - u * u), 1.5)
      const envAcross = Math.exp(-(dv * dv) / 0.25) * Math.max(0, 1 - v * v)
      const env = envAlong * envAcross
      if (env < 0.004) continue

      // 纵横比补偿的域扭曲（Domain Warping）：u 轴频率更高，宽幅铺展时依然保持柔和翻涌的星云团块
      const wx = fbm2(u * 4.4 + 4.1, dv * 2.1 + 1.3, 11)
      const wy = fbm2(u * 4.4 + 9.2, dv * 2.1 + 6.7, 29)
      const cloud = fbm2(u * 5.4 + wx * 1.45, dv * 2.6 + wy * 1.25, 53)

      // 银河中轴暗尘裂隙（Great Rift），增强立体层次感
      const riftNoise = fbm2(u * 6.2 + 1.8, dv * 3.1 + 3.4, 97)
      const riftDist = Math.abs(dv - (riftNoise - 0.5) * 0.34)
      const dustRift = 1 - 0.52 * Math.exp(-(riftDist * riftDist) / 0.022) * envAlong

      const density = Math.max(0, (cloud - 0.23) * 1.58) * env * dustRift
      if (density < 0.004) continue

      // 色彩分层：外缘深蓝紫 -> 中段幽青星云 -> 核心淡银星尘雾
      const coreGlow = Math.exp(-(dv * dv) / 0.065) * envAlong * Math.max(0, cloud - 0.34) * 1.38
      const tealBias = smoothNoise2(u * 3.4 + 7.5, dv * 1.8 + 2.1, 131)

      const rCol = Math.min(255, 44 + 62 * (1 - tealBias) + 136 * coreGlow)
      const gCol = Math.min(255, 88 + 102 * tealBias + 132 * coreGlow)
      const bCol = Math.min(255, 170 + 60 * (0.5 + 0.5 * tealBias) + 92 * coreGlow)
      const alpha = Math.min(0.66, density * 0.5 + coreGlow * 0.26)

      const idx = (py * gw + px) * 4
      data[idx] = rCol
      data[idx + 1] = gCol
      data[idx + 2] = bCol
      data[idx + 3] = Math.round(alpha * 255)
    }
  }
  lctx.putImageData(img, 0, 0)

  // 平滑双线性放大到 512×256，消除低频网格颗粒
  const out = document.createElement('canvas')
  out.width = 512
  out.height = 256
  const octx = out.getContext('2d')!
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'
  octx.drawImage(low, 0, 0, 512, 256)
  return out
}

/** 离屏烘焙单个色相的柔和星团局部星云雾（128×128，不发糊、有气态层次）。 */
function bakeClusterMist(glowHex: string, tintHex: string, seed: number): HTMLCanvasElement {
  const g = 64
  const low = document.createElement('canvas')
  low.width = g
  low.height = g
  const ctx = low.getContext('2d')!
  const img = ctx.createImageData(g, g)
  const data = img.data
  const [gr, gg, gb] = parseHexRgb(glowHex)
  const [tr, tg, tb] = parseHexRgb(tintHex)

  for (let py = 0; py < g; py++) {
    const ny = (py + 0.5) / g * 2 - 1
    for (let px = 0; px < g; px++) {
      const nx = (px + 0.5) / g * 2 - 1
      const r2 = nx * nx + ny * ny
      if (r2 >= 1) continue
      const falloff = Math.pow(1 - r2, 2.2)
      const n = fbm2(nx * 2.1 + 3.2, ny * 2.1 + 5.7, seed)
      const a = falloff * (0.42 + 0.75 * n) * 0.22
      const idx = (py * g + px) * 4
      data[idx] = gr * 0.55 + tr * 0.45
      data[idx + 1] = gg * 0.55 + tg * 0.45
      data[idx + 2] = gb * 0.55 + tb * 0.45
      data[idx + 3] = Math.round(Math.min(1, a) * 255)
    }
  }
  ctx.putImageData(img, 0, 0)

  const out = document.createElement('canvas')
  out.width = 128
  out.height = 128
  const octx = out.getContext('2d')!
  octx.imageSmoothingEnabled = true
  octx.drawImage(low, 0, 0, 128, 128)
  return out
}

function ensureSprites(): StarSpriteSet {
  if (spriteCache) return spriteCache
  spriteCache = {
    major: new Array<HTMLCanvasElement | undefined>(PALETTE_COUNT),
    minor: new Array<HTMLCanvasElement | undefined>(PALETTE_COUNT),
    clusterMist: new Array<HTMLCanvasElement | undefined>(PALETTE_COUNT),
    galaxyRibbon: bakeGalaxyRibbonTexture(),
  }
  return spriteCache
}

function getMajorSprite(sprites: StarSpriteSet, idx: number): HTMLCanvasElement {
  let tex = sprites.major[idx]
  if (!tex) {
    const pal = STAR_PALETTE[idx]!
    tex = bakeOpticalStarSprite(256, pal.core, pal.glow, pal.tint, true)
    sprites.major[idx] = tex
  }
  return tex
}

function getMinorSprite(sprites: StarSpriteSet, idx: number): HTMLCanvasElement {
  let tex = sprites.minor[idx]
  if (!tex) {
    const pal = STAR_PALETTE[idx]!
    tex = bakeOpticalStarSprite(192, pal.core, pal.glow, pal.tint, false)
    sprites.minor[idx] = tex
  }
  return tex
}

function getClusterMist(sprites: StarSpriteSet, idx: number): HTMLCanvasElement {
  let tex = sprites.clusterMist[idx]
  if (!tex) {
    const pal = STAR_PALETTE[idx]!
    tex = bakeClusterMist(pal.glow, pal.tint, 211 + idx * 31)
    sprites.clusterMist[idx] = tex
  }
  return tex
}

// ── 画布分辨率同步与按需 rAF 驱动 ──
let rafId = 0
let reducedMotion = false
let pageHidden = false
let cachedW = 0
let cachedH = 0

function syncCanvasSize(): CanvasRenderingContext2D | null {
  const el = canvasEl.value
  if (!el) return null
  const w = Math.max(1, Math.round(props.bounds.width))
  const h = Math.max(1, Math.round(props.bounds.height))
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const targetW = Math.round(w * dpr)
  const targetH = Math.round(h * dpr)
  cachedW = w
  cachedH = h
  if (el.width !== targetW || el.height !== targetH) {
    el.width = targetW
    el.height = targetH
  }
  const ctx = el.getContext('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return ctx
}

function drawFrame(nowMs: number): void {
  const p = props.progress
  const data = field.value
  if (p <= 0.005 || !data) return
  const ctx = syncCanvasSize()
  if (!ctx) return
  const sprites = ensureSprites()

  const w = cachedW
  const h = cachedH
  const ox = props.offset.x
  const oy = props.offset.y
  const z = props.zoom
  const starScale = computeStarZoomScale(z)
  const mistScale = Math.max(0.45, Math.min(1.5, Math.pow(Math.max(0.02, z) / 0.1, 0.72)))
  const lineScale = 0.72 + 0.28 * starScale
  const t = reducedMotion ? 0 : nowMs * 0.001

  ctx.clearRect(0, 0, w, h)

  // 1. 深邃纯黑午夜天幕（高对比度，烘托星光通透感）
  ctx.save()
  ctx.globalAlpha = p * 0.985
  const bgGrad = ctx.createRadialGradient(
    w * 0.5,
    h * 0.48,
    Math.min(w, h) * 0.04,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.82,
  )
  bgGrad.addColorStop(0, '#0a101d')
  bgGrad.addColorStop(0.55, '#060a13')
  bgGrad.addColorStop(1, '#03050a')
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, w, h)
  ctx.restore()

  const band = data.band
  const bandSx = band.centerX * z + ox
  const bandSy = band.centerY * z + oy
  const bandRx = Math.max(220, band.radiusMajor * z)
  const bandRy = Math.max(115, band.radiusMinor * z)

  // 2. 极轻盈的天球坐标同心细弧（精密星图氛围，不喧宾夺主）
  if (p > 0.2) {
    const gridAlpha = (p - 0.2) / 0.8 * 0.065
    ctx.save()
    ctx.strokeStyle = `rgba(154, 198, 232, ${gridAlpha})`
    ctx.lineWidth = 0.8
    const baseR = Math.max(130, bandRx * 0.42)
    for (let ring = 1; ring <= 3; ring++) {
      ctx.beginPath()
      ctx.arc(bandSx, bandSy, baseR * ring, 0, Math.PI * 2)
      ctx.stroke()
    }
    // 过节点质心的极淡主/副方位基准线
    ctx.strokeStyle = `rgba(154, 198, 232, ${gridAlpha * 0.72})`
    ctx.setLineDash([3, 7])
    const axisLen = baseR * 3.1
    const ca = Math.cos(band.angle)
    const sa = Math.sin(band.angle)
    ctx.beginPath()
    ctx.moveTo(bandSx - ca * axisLen, bandSy - sa * axisLen)
    ctx.lineTo(bandSx + ca * axisLen, bandSy + sa * axisLen)
    ctx.moveTo(bandSx + sa * axisLen * 0.75, bandSy - ca * axisLen * 0.75)
    ctx.lineTo(bandSx - sa * axisLen * 0.75, bandSy + ca * axisLen * 0.75)
    ctx.stroke()
    ctx.restore()
  }

  // 3. 沿节点分布 PCA 主轴流淌的丝绸气态星河带（FBM 暗尘裂隙 + 双向层次叠绘）
  ctx.save()
  ctx.globalCompositeOperation = 'screen'
  ctx.translate(bandSx, bandSy)
  ctx.rotate(band.angle)

  // 主云带（强度柔和内敛，衬托前景恒星与星座直线）
  ctx.globalAlpha = p * 0.69
  ctx.drawImage(sprites.galaxyRibbon, -bandRx * 1.18, -bandRy * 1.12, bandRx * 2.36, bandRy * 2.24)

  // 错角微偏移第二层柔和云缕，增加星云流动纵深
  ctx.rotate(0.11)
  ctx.globalAlpha = p * 0.315
  ctx.drawImage(sprites.galaxyRibbon, -bandRx * 0.92, -bandRy * 0.85, bandRx * 1.84, bandRy * 1.7)
  ctx.restore()

  // 4. 节点分布局部气态星云呼应（仅在真实节点周围晕染极淡星云色，节点越密集星河越亮）
  const stars = data.stars
  ctx.save()
  ctx.globalCompositeOperation = 'screen'
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i]!
    const sx = s.worldX * z + ox
    const sy = s.worldY * z + oy
    const mistR =
      (s.role === 'output' ? 108 : s.role === 'input' ? 96 : 52 + s.degree * 11) * mistScale * (0.78 + 0.22 * p)
    if (sx + mistR < 0 || sx - mistR > w || sy + mistR < 0 || sy - mistR > h) continue
    ctx.globalAlpha = p * (s.role === 'output' ? 0.51 : s.role === 'input' ? 0.435 : 0.255)
    ctx.drawImage(getClusterMist(sprites, s.paletteIdx), sx - mistR, sy - mistR, mistR * 2, mistR * 2)
  }
  ctx.restore()

  // 5. 经典星座图直线（在两颗星核周围留出优雅呼吸间隙，不切穿星核）
  const lines = data.lines
  ctx.save()
  ctx.lineCap = 'round'
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const a = stars[line.fromIdx]!
    const b = stars[line.toIdx]!
    const ax = a.worldX * z + ox
    const ay = a.worldY * z + oy
    const bx = b.worldX * z + ox
    const by = b.worldY * z + oy

    if (
      Math.max(ax, bx) < -24 ||
      Math.min(ax, bx) > w + 24 ||
      Math.max(ay, by) < -24 ||
      Math.min(ay, by) > h + 24
    ) {
      continue
    }

    const clearA = a.clearance * starScale
    const clearB = b.clearance * starScale
    const dx = bx - ax
    const dy = by - ay
    const dist = Math.hypot(dx, dy)
    if (dist <= clearA + clearB + 2) continue

    const ux = dx / dist
    const uy = dy / dist
    const x1 = ax + ux * clearA
    const y1 = ay + uy * clearA
    const x2 = bx - ux * clearB
    const y2 = by - uy * clearB

    const highlighted =
      hoveredStarId.value === a.id ||
      hoveredStarId.value === b.id ||
      props.selectedIds.has(a.id) ||
      props.selectedIds.has(b.id)

    const palA = PALETTE_GLOW_RGB[line.fromPalette]!
    const palB = PALETTE_GLOW_RGB[line.toPalette]!
    const lineGrad = ctx.createLinearGradient(x1, y1, x2, y2)
    if (highlighted) {
      lineGrad.addColorStop(0, rgba(palA, 0.9 * p))
      lineGrad.addColorStop(0.5, `rgba(224, 244, 255, ${0.74 * p})`)
      lineGrad.addColorStop(1, rgba(palB, 0.9 * p))
    } else {
      lineGrad.addColorStop(0, rgba(palA, 0.52 * p))
      lineGrad.addColorStop(0.5, `rgba(186, 222, 252, ${0.38 * p})`)
      lineGrad.addColorStop(1, rgba(palB, 0.52 * p))
    }

    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.lineWidth = (highlighted ? 1.65 : 1.05) * lineScale
    ctx.strokeStyle = lineGrad
    ctx.stroke()

    // 极纤细的星轨流光短矢沿星座直线平滑滑行（表明数据流向，不破坏星座极简感）
    if (!reducedMotion && p > 0.45 && dist > 30 * starScale) {
      const travel = dist - clearA - clearB
      const segLen = Math.min(32 * starScale, travel * 0.32)
      const u = (t * line.pulseSpeed + line.pulsePhase) % 1
      const head = u * travel
      const tail = Math.max(0, head - segLen)
      const fade = Math.sin(u * Math.PI)
      if (head > tail + 1 && fade > 0.05) {
        const sx1 = x1 + ux * tail
        const sy1 = y1 + uy * tail
        const sx2 = x1 + ux * head
        const sy2 = y1 + uy * head
        const pGrad = ctx.createLinearGradient(sx1, sy1, sx2, sy2)
        pGrad.addColorStop(0, rgba(palA, 0))
        pGrad.addColorStop(1, `rgba(244, 252, 255, ${(highlighted ? 0.96 : 0.68) * fade * p})`)
        ctx.beginPath()
        ctx.moveTo(sx1, sy1)
        ctx.lineTo(sx2, sy2)
        ctx.lineWidth = (highlighted ? 2.0 : 1.4) * lineScale
        ctx.strokeStyle = pGrad
        ctx.stroke()
      }
    }
  }
  ctx.restore()

  // 6. 真实节点光学恒星层（仅画节点星，零虚假伴星）
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i]!
    const sx = s.worldX * z + ox
    const sy = s.worldY * z + oy
    if (sx < -80 || sx > w + 80 || sy < -80 || sy > h + 80) continue

    const isHovered = hoveredStarId.value === s.id
    const isSelected = props.selectedIds.has(s.id)
    const isAnchor = s.role !== 'normal'
    const breathe = 0.94 + 0.06 * Math.sin(t * s.twinkleSpeed + s.phase)
    const boost = isHovered ? 1.24 : isSelected ? 1.12 : isAnchor ? 1.05 : 1
    const r = s.spriteRadius * starScale * boost * breathe
    const tex =
      s.magnitude === 0 || isHovered
        ? getMajorSprite(sprites, s.paletteIdx)
        : getMinorSprite(sprites, s.paletteIdx)

    ctx.globalAlpha = Math.min(1, p * (isAnchor ? 1 : 0.96 + 0.04 * breathe))
    ctx.drawImage(tex, sx - r, sy - r, r * 2, r * 2)

    // 输入/输出锚点星的默认高亮细环 + 悬停或选中星辰的精密星图轨道环（随次线性星体倍率同步缩放）
    const scaledClearance = s.clearance * starScale
    if (isHovered || isSelected) {
      const ringR = scaledClearance + (isHovered ? 7.5 : 5) * starScale
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      ctx.strokeStyle = isHovered ? `rgba(165, 235, 205, ${0.92 * p})` : `rgba(142, 217, 191, ${0.74 * p})`
      ctx.lineWidth = (isHovered ? 1.3 : 1.05) * lineScale
      if (!isHovered) ctx.setLineDash([2.5, 3.5])
      ctx.beginPath()
      ctx.arc(sx, sy, ringR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    } else if (isAnchor) {
      const ringR = scaledClearance + 2.8 * starScale
      const anchorRgb = PALETTE_GLOW_RGB[s.paletteIdx]!
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      ctx.strokeStyle = rgba(anchorRgb, 0.56 * p)
      ctx.lineWidth = 0.95 * lineScale
      ctx.beginPath()
      ctx.arc(sx, sy, ringR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
  }
  ctx.restore()

  // 7. 关键锚点星（输入源星、输出主星）及当前选中星的极简星图注记（自动避让连线密集侧，带深色描边零干扰）
  if (p > 0.65) {
    const labelAlpha = ((p - 0.65) / 0.35) * 0.84
    ctx.save()
    ctx.font = "500 10.5px 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif"
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 3
    ctx.strokeStyle = `rgba(4, 8, 16, ${labelAlpha * 0.92})`
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i]!
      const isSelected = props.selectedIds.has(s.id)
      if (s.role === 'normal' && !isSelected) continue
      if (hoveredStarId.value === s.id) continue
      const sx = s.worldX * z + ox
      const sy = s.worldY * z + oy
      if (sx < -60 || sx > w + 60 || sy < -20 || sy > h + 20) continue
      ctx.textAlign = s.labelSide < 0 ? 'right' : 'left'
      const lx = sx + s.labelSide * (s.clearance * starScale + 10)
      ctx.strokeText(s.title, lx, sy)
      if (s.role === 'output') {
        ctx.fillStyle = `rgba(255, 236, 196, ${labelAlpha})`
      } else if (s.role === 'input') {
        const rgb = PALETTE_GLOW_RGB[s.paletteIdx]!
        const lr = Math.round(rgb[0] * 0.45 + 255 * 0.55)
        const lg = Math.round(rgb[1] * 0.45 + 255 * 0.55)
        const lb = Math.round(rgb[2] * 0.45 + 255 * 0.55)
        ctx.fillStyle = `rgba(${lr}, ${lg}, ${lb}, ${labelAlpha})`
      } else {
        ctx.fillStyle = `rgba(196, 232, 220, ${labelAlpha * 0.92})`
      }
      ctx.fillText(s.title, lx, sy)
    }
    ctx.restore()
  }
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function scheduleLoop(): void {
  stopLoop()
  if (!isVisible.value || pageHidden) return
  if (reducedMotion) {
    rafId = requestAnimationFrame(now => {
      rafId = 0
      drawFrame(now)
    })
    return
  }
  const tick = (now: number) => {
    if (!isVisible.value || pageHidden) {
      rafId = 0
      return
    }
    drawFrame(now)
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

function hitTestStar(localX: number, localY: number): GalaxyStar | null {
  const data = field.value
  if (!data || !isInteractive.value) return null
  const ox = props.offset.x
  const oy = props.offset.y
  const z = props.zoom
  const hitR = Math.max(14, 22 * computeStarZoomScale(z))
  let best: GalaxyStar | null = null
  let bestDist2 = hitR * hitR
  for (let i = 0; i < data.stars.length; i++) {
    const s = data.stars[i]!
    const sx = s.worldX * z + ox
    const sy = s.worldY * z + oy
    const dx = localX - sx
    const dy = localY - sy
    const d2 = dx * dx + dy * dy
    if (d2 < bestDist2) {
      bestDist2 = d2
      best = s
    }
  }
  return best
}

function handleSurfacePointerMove(localPt: Point): void {
  if (!isInteractive.value) {
    if (hoveredStarId.value) hoveredStarId.value = null
    return
  }
  const hit = hitTestStar(localPt.x, localPt.y)
  hoveredStarId.value = hit?.id ?? null
  if (hit) {
    hoveredScreen.value = {
      x: hit.worldX * props.zoom + props.offset.x,
      y: hit.worldY * props.zoom + props.offset.y,
    }
  }
}

function handleSurfacePointerLeave(): void {
  hoveredStarId.value = null
}

function handleSurfaceClick(localPt: Point): boolean {
  if (!isInteractive.value) return false
  const hit = hitTestStar(localPt.x, localPt.y)
  if (!hit) {
    if (props.selected || props.selectedIds.size > 0) {
      emit('clear-selection')
    }
    return false
  }
  emit('select', hit.id)
  return true
}

function handleSurfaceDblClick(localPt: Point): boolean {
  if (!isInteractive.value) return false
  const hit = hitTestStar(localPt.x, localPt.y)
  if (hit) {
    emit('select', hit.id)
    emit('focus-star', { x: hit.worldX, y: hit.worldY })
    return true
  }
  emit('exit-galaxy')
  return true
}

defineExpose({
  handleSurfacePointerMove,
  handleSurfacePointerLeave,
  handleSurfaceClick,
  handleSurfaceDblClick,
})

watch(isVisible, visible => {
  if (!visible) {
    hoveredStarId.value = null
    stopLoop()
    return
  }
  scheduleLoop()
})

watch(
  [
    () => props.progress,
    () => props.offset,
    () => props.zoom,
    () => props.bounds,
    field,
    hoveredStarId,
    () => props.selectedIds,
  ],
  () => {
    if (!isVisible.value) return
    if (reducedMotion) scheduleLoop()
    else if (!rafId && !pageHidden) scheduleLoop()
  },
  { flush: 'post' },
)

function onVisibilityChange(): void {
  pageHidden = document.hidden
  if (pageHidden) stopLoop()
  else if (isVisible.value) scheduleLoop()
}

let motionQuery: MediaQueryList | null = null
function onMotionChange(e: MediaQueryListEvent): void {
  reducedMotion = e.matches
  if (isVisible.value) scheduleLoop()
}

onMounted(() => {
  motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
  reducedMotion = motionQuery?.matches ?? false
  motionQuery?.addEventListener('change', onMotionChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (isVisible.value) scheduleLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  motionQuery?.removeEventListener('change', onMotionChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div v-if="isVisible" class="starry-galaxy-layer" aria-hidden="true">
    <canvas ref="canvasEl" class="starry-galaxy-canvas" />

    <div
      v-if="hoveredStar && isInteractive"
      class="star-tooltip"
      :style="{
        left: Math.min(bounds.width - 186, Math.max(12, hoveredScreen.x + 16)) + 'px',
        top: Math.max(12, hoveredScreen.y - 44) + 'px',
        '--star-color': hoveredStar.colorHex,
      }"
    >
      <div class="star-tooltip-head">
        <i />
        <strong>{{ hoveredStar.title }}</strong>
        <span>{{ hoveredStar.subtitle }}</span>
      </div>
      <small>{{ hoveredStar.degree }} 条星轨 · 双击聚焦节点</small>
    </div>

    <div
      v-if="progress > 0.65 && field"
      class="galaxy-banner"
      :style="{ opacity: Math.min(1, (progress - 0.65) / 0.35) }"
      @pointerdown.stop
    >
      <span class="galaxy-spark">✦</span>
      <span class="galaxy-title">繁星 · 星河</span>
      <span class="galaxy-meta">{{ field.stars.length }} 颗星 · {{ field.lines.length }} 条星座线</span>
      <button type="button" class="galaxy-return" @click="emit('exit-galaxy')">返回节点图</button>
    </div>
  </div>
</template>

<style scoped>
.starry-galaxy-layer {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  overflow: hidden;
}
.starry-galaxy-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.star-tooltip {
  position: absolute;
  pointer-events: none;
  display: grid;
  gap: 2px;
  padding: 6px 10px;
  border-radius: 7px;
  background: rgba(7, 12, 22, 0.88);
  border: 1px solid color-mix(in srgb, var(--star-color) 48%, #2a3b52);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  color: #eaf2fb;
  white-space: nowrap;
}
.star-tooltip-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.star-tooltip-head i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--star-color);
  box-shadow: 0 0 8px var(--star-color);
}
.star-tooltip-head strong {
  font-size: 12px;
  font-weight: 600;
}
.star-tooltip-head span {
  font: 10px var(--canvas-mono, monospace);
  color: #8fa5be;
}
.star-tooltip small {
  font-size: 10px;
  color: #9dc2b8;
}
.galaxy-banner {
  position: absolute;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 6px 14px;
  border-radius: 999px;
  background: rgba(7, 12, 22, 0.8);
  border: 1px solid rgba(142, 217, 191, 0.28);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(12px);
  color: #dcebe7;
  font-size: 12px;
  white-space: nowrap;
}
.galaxy-spark {
  color: #9be5cb;
  font-size: 13px;
}
.galaxy-title {
  font-weight: 600;
  letter-spacing: 0.05em;
  color: #f0f7f5;
}
.galaxy-meta {
  font: 11px var(--canvas-mono, monospace);
  color: #8ea9be;
}
.galaxy-return {
  border: 1px solid rgba(155, 229, 203, 0.35);
  background: rgba(142, 217, 191, 0.14);
  color: #c7f6e4;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 11px;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease;
}
.galaxy-return:hover {
  background: rgba(142, 217, 191, 0.25);
  border-color: rgba(155, 229, 203, 0.65);
  color: #fff;
}
@media (max-width: 640px) {
  .galaxy-meta {
    display: none;
  }
}
</style>
