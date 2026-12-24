/**
 * 星座星河五通道实例几何、材质装配与按需脏区缓冲更新模块。
 * - 修复启动期重复 TypedArray 分配；
 * - 恒星的几何与颜色属性保持静态，选中状态变化时仅更新 `aStarState` 缓冲。
 */

import { attribute, float, instanceIndex, positionGeometry, uniform, varying, vec3 } from 'three/tsl'
import {
  AdditiveBlending,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  StaticDrawUsage,
  type Node,
  type PlaneGeometry,
  type UniformNode,
  type Vector4,
} from 'three/webgpu'
import { BG_TILE_MIN_ZOOM, STAR_PALETTE, type GalaxyField } from './galaxyField'
import {
  STAR_TILE_SIZE,
  STAR_TILE_ZOOM_POWER,
  STARS_PER_TILE,
  wgslDistantStar,
  wgslDistantStarFrag,
  wgslDustFrag,
  wgslDustVertCol,
  wgslDustVertLocal,
  wgslDustVertPos,
  wgslLineFrag,
  wgslLineVertCoord,
  wgslLineVertPos,
  wgslMeteorFrag,
  wgslMeteorVertCoord,
  wgslMeteorVertPos,
  wgslStarFrag,
  wgslStarVertLocal,
  wgslStarVertPos,
} from './galaxyShaders'

const INITIAL_STAR_CAP = 256
const INITIAL_LINE_CAP = 512
const BG_DUST_COUNT = 1600
const MAX_FLOW_SPARKS = 120
const MAX_DUST_CAP = BG_DUST_COUNT + MAX_FLOW_SPARKS
/** 并发活跃的深空微流星实例槽位总数（由 WGSL 按时间周期哈希循环复用）。 */
export const METEOR_SLOT_COUNT = 7

function parseHexLinear(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '')
  const v = Number.parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16)
  if (!Number.isFinite(v)) return [0.12, 0.68, 1.0]
  const toLin = (byte: number) => Math.pow(byte / 255, 2.2)
  return [toLin((v >> 16) & 255), toLin((v >> 8) & 255), toLin(v & 255)]
}

const PALETTE_GLOW: readonly (readonly [number, number, number])[] = STAR_PALETTE.map(p => parseHexLinear(p.glow))
const PALETTE_TINT: readonly (readonly [number, number, number])[] = STAR_PALETTE.map(p => parseHexLinear(p.tint))

function fract(x: number): number {
  return x - Math.floor(x)
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function serializeSelectedIds(ids: ReadonlySet<string>): string {
  if (ids.size === 0) return ''
  if (ids.size === 1) {
    for (const id of ids) return id
  }
  return Array.from(ids).join('\u0001')
}

function copyBaseQuad(baseQuad: PlaneGeometry, instGeo: InstancedBufferGeometry): void {
  instGeo.index = baseQuad.index
  instGeo.setAttribute('position', baseQuad.getAttribute('position')!)
  instGeo.setAttribute('uv', baseQuad.getAttribute('uv')!)
}

function createAdditiveQuadMaterial(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial()
  mat.toneMapped = false
  mat.transparent = true
  mat.blending = AdditiveBlending
  mat.depthTest = false
  mat.depthWrite = false
  mat.side = DoubleSide
  mat.opacityNode = float(1.0)
  return mat
}

/** 星云与各实例通道共享的分辨率、时间、相机和星云主轴。 */
export interface GalaxySharedUniforms {
  readonly uRes: UniformNode<'vec4', Vector4>
  readonly uTime: UniformNode<'float', number>
  readonly uView: UniformNode<'vec4', Vector4>
  readonly uBand: UniformNode<'vec4', Vector4>
}

/** 封装星座星河五个 WebGPU 多实例渲染通道的几何缓冲与按需脏区上传。 */
export class GalaxyRenderPasses {
  private readonly baseQuad: PlaneGeometry
  private readonly uniforms: GalaxySharedUniforms

  // Pass 0: 远景星群。实例序号即随机采样的输入，无需分配或上传星表。
  private readonly distantColumns = uniform(1)
  readonly distantGeo = new InstancedBufferGeometry()
  readonly distantMat = createAdditiveQuadMaterial()
  readonly distantMesh = new Mesh(this.distantGeo, this.distantMat)

  // Pass 1: 深空星空 + 微晶流沙
  private readonly dustPosBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustCfgBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustExtraBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustMotionBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustPosAttr: InstancedBufferAttribute
  private readonly dustCfgAttr: InstancedBufferAttribute
  private readonly dustExtraAttr: InstancedBufferAttribute
  private readonly dustMotionAttr: InstancedBufferAttribute
  readonly dustGeo = new InstancedBufferGeometry()
  readonly dustMat: MeshBasicNodeMaterial
  readonly dustMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastDustField: GalaxyField | null = null
  private readonly dustSeed = Math.floor(Math.random() * 0x100000000)
  private cachedDustCount = 0

  // Pass 2: 三维深空微流星
  readonly meteorGeo = new InstancedBufferGeometry()
  readonly meteorMat: MeshBasicNodeMaterial
  readonly meteorMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>

  // Pass 3: 银蓝星轨
  private lineCap = 0
  private lineEndpointsBuf!: Float32Array
  private lineColABuf!: Float32Array
  private lineColBBuf!: Float32Array
  private lineMetaBuf!: Float32Array
  private lineEndpointsAttr!: InstancedBufferAttribute
  private lineColAAttr!: InstancedBufferAttribute
  private lineColBAttr!: InstancedBufferAttribute
  private lineMetaAttr!: InstancedBufferAttribute
  readonly lineGeo = new InstancedBufferGeometry()
  readonly lineMat: MeshBasicNodeMaterial
  readonly lineMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastLineField: GalaxyField | null = null
  private cachedLineCount = 0

  // Pass 4: 光学衍射恒星（静态 3 缓冲 + 交互动态 1 缓冲）
  private starCap = 0
  private starGeomBuf!: Float32Array
  private starGlowBuf!: Float32Array
  private starTintBuf!: Float32Array
  private starStateBuf!: Float32Array
  private starGeomAttr!: InstancedBufferAttribute
  private starGlowAttr!: InstancedBufferAttribute
  private starTintAttr!: InstancedBufferAttribute
  private starStateAttr!: InstancedBufferAttribute
  readonly starGeo = new InstancedBufferGeometry()
  readonly starMat: MeshBasicNodeMaterial
  readonly starMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastStarField: GalaxyField | null = null
  private lastSelectedKey = ''
  private cachedStarCount = 0

  constructor(baseQuad: PlaneGeometry, uniforms: GalaxySharedUniforms) {
    this.baseQuad = baseQuad
    this.uniforms = uniforms
    const { uRes, uTime, uView } = uniforms

    copyBaseQuad(baseQuad, this.distantGeo)
    const point = wgslDistantStar({
      index: instanceIndex,
      columns: this.distantColumns,
      seed: uniform(Math.floor(Math.random() * 0x1000000)),
      resInfo: uRes,
      viewVec: uView,
    }) as unknown as Node<'vec4'>
    const local = positionGeometry.xy.mul(3.2)
    this.distantMat.positionNode = vec3(point.xy.add(local.mul(point.z)), -1.9)
    this.distantMat.colorNode = wgslDistantStarFrag({
      local: varying(vec3(local, point.w), 'vGalDistant'),
    }) as unknown as Node<'vec3'>
    this.distantMesh.frustumCulled = false
    this.distantMesh.renderOrder = -1

    // 通道 1：深空星空与微晶流沙
    copyBaseQuad(baseQuad, this.dustGeo)
    this.dustPosAttr = new InstancedBufferAttribute(this.dustPosBuf, 4).setUsage(StaticDrawUsage)
    this.dustCfgAttr = new InstancedBufferAttribute(this.dustCfgBuf, 4).setUsage(StaticDrawUsage)
    this.dustExtraAttr = new InstancedBufferAttribute(this.dustExtraBuf, 4).setUsage(StaticDrawUsage)
    this.dustMotionAttr = new InstancedBufferAttribute(this.dustMotionBuf, 4).setUsage(StaticDrawUsage)
    this.dustGeo.setAttribute('aDustPos', this.dustPosAttr)
    this.dustGeo.setAttribute('aDustCfg', this.dustCfgAttr)
    this.dustGeo.setAttribute('aDustExtra', this.dustExtraAttr)
    this.dustGeo.setAttribute('aDustMotion', this.dustMotionAttr)
    this.dustGeo.instanceCount = 0

    this.dustMat = createAdditiveQuadMaterial()
    const aDustPos = attribute('aDustPos', 'vec4')
    const aDustCfg = attribute('aDustCfg', 'vec4')
    const aDustExtra = attribute('aDustExtra', 'vec4')
    const aDustMotion = attribute('aDustMotion', 'vec4')
    this.dustMat.positionNode = wgslDustVertPos({
      quadPos: positionGeometry,
      dustPos: aDustPos,
      dustCfg: aDustCfg,
      dustExtra: aDustExtra,
      dustMotion: aDustMotion,
      resInfo: uRes,
      viewVec: uView,
      timeSec: uTime,
    })
    const vDustUv = varying(
      wgslDustVertLocal({
        quadPos: positionGeometry,
        dustPos: aDustPos,
        dustCfg: aDustCfg,
        dustExtra: aDustExtra,
        dustMotion: aDustMotion,
        resInfo: uRes,
        viewVec: uView,
        timeSec: uTime,
      }),
      'vGalDustUv',
    )
    const vDustCol = varying(
      wgslDustVertCol({
        dustPos: aDustPos,
        dustCfg: aDustCfg,
        dustExtra: aDustExtra,
        viewVec: uView,
        timeSec: uTime,
      }),
      'vGalDustCol',
    )
    this.dustMat.colorNode = wgslDustFrag({
      localInfo: vDustUv,
      dustCol: vDustCol,
      resInfo: uRes,
    }) as unknown as Node<'vec3'>
    this.dustMesh = new Mesh(this.dustGeo, this.dustMat)
    this.dustMesh.frustumCulled = false
    this.dustMesh.renderOrder = 0

    // 通道 2：周期哈希三维深空微流星
    const meteorCfgBuf = new Float32Array(METEOR_SLOT_COUNT * 4)
    const meteorCycles = [4.1, 4.9, 5.7, 6.5, 7.3, 8.2, 9.3] as const
    const meteorActives = [0.86, 0.96, 1.05, 0.92, 1.14, 1.02, 1.22] as const
    const meteorAlphas = [3.6, 6.2, 9.4, 13.0, 5.0, 17.5, 8.0] as const
    for (let i = 0; i < METEOR_SLOT_COUNT; i++) {
      const base = i * 4
      meteorCfgBuf[base] = i + 1.37
      meteorCfgBuf[base + 1] = meteorCycles[i]!
      meteorCfgBuf[base + 2] = meteorActives[i]!
      meteorCfgBuf[base + 3] = meteorAlphas[i]!
    }
    copyBaseQuad(baseQuad, this.meteorGeo)
    this.meteorGeo.setAttribute('aMeteorCfg', new InstancedBufferAttribute(meteorCfgBuf, 4).setUsage(StaticDrawUsage))
    this.meteorGeo.instanceCount = METEOR_SLOT_COUNT

    this.meteorMat = createAdditiveQuadMaterial()
    const aMeteorCfg = attribute('aMeteorCfg', 'vec4')
    this.meteorMat.positionNode = wgslMeteorVertPos({
      quadPos: positionGeometry,
      meteorCfg: aMeteorCfg,
      resInfo: uRes,
      viewVec: uView,
      timeSec: uTime,
    })
    const vMeteorCoord = varying(
      wgslMeteorVertCoord({
        quadPos: positionGeometry,
        meteorCfg: aMeteorCfg,
        resInfo: uRes,
        timeSec: uTime,
      }),
      'vGalMeteorCoord',
    )
    this.meteorMat.colorNode = wgslMeteorFrag({
      mCoord: vMeteorCoord,
      resInfo: uRes,
    }) as unknown as Node<'vec3'>
    this.meteorMesh = new Mesh(this.meteorGeo, this.meteorMat)
    this.meteorMesh.frustumCulled = false
    this.meteorMesh.renderOrder = 0.5

    // 通道 3：节点连线星座星轨与流光
    this.allocateLineBuffers(INITIAL_LINE_CAP)
    this.lineMat = createAdditiveQuadMaterial()
    const aEndpoints = attribute('aEndpoints', 'vec4')
    const aColorA = attribute('aColorA', 'vec4')
    const aColorB = attribute('aColorB', 'vec4')
    const aLineMeta = attribute('aLineMeta', 'vec4')
    const lineParams = {
      endpoints: aEndpoints,
      lineCfg: aLineMeta,
      resInfo: uRes,
      viewVec: uView,
    }
    const lineCoord = wgslLineVertCoord({
      ...lineParams,
      quadPos: positionGeometry,
    })
    this.lineMat.positionNode = wgslLineVertPos({
      ...lineParams,
      coordVec: lineCoord,
    })
    this.lineMat.colorNode = wgslLineFrag({
      coordVec: varying(lineCoord, 'vGalLineCoord'),
      colA: varying(aColorA, 'vGalLineColA'),
      colB: varying(aColorB, 'vGalLineColB'),
      lineCfg: varying(aLineMeta, 'vGalLineCfg'),
      resInfo: uRes,
      timeSec: uTime,
    }) as unknown as Node<'vec3'>
    this.lineMesh = new Mesh(this.lineGeo, this.lineMat)
    this.lineMesh.frustumCulled = false
    this.lineMesh.renderOrder = 1

    // 通道 4：节点光学衍射恒星
    this.allocateStarBuffers(INITIAL_STAR_CAP)
    this.starMat = createAdditiveQuadMaterial()
    const aStarGeom = attribute('aStarGeom', 'vec4')
    const aStarGlow = attribute('aStarGlow', 'vec4')
    const aStarTint = attribute('aStarTint', 'vec4')
    const aStarState = attribute('aStarState', 'vec4')
    this.starMat.positionNode = wgslStarVertPos({
      quadPos: positionGeometry,
      starWorld: aStarGeom,
      starState: aStarState,
      resInfo: uRes,
      viewVec: uView,
    })
    const vStarLocal = varying(
      wgslStarVertLocal({
        quadPos: positionGeometry,
        starWorld: aStarGeom,
        starState: aStarState,
        viewVec: uView,
      }),
      'vGalStarLocal',
    )
    this.starMat.colorNode = wgslStarFrag({
      starLocal: vStarLocal,
      glowCol: varying(aStarGlow, 'vGalStarGlow'),
      tintCol: varying(aStarTint, 'vGalStarTint'),
      starState: varying(aStarState, 'vGalStarState'),
      resInfo: uRes,
      viewVec: uView,
      timeSec: uTime,
    }) as unknown as Node<'vec3'>
    this.starMesh = new Mesh(this.starGeo, this.starMat)
    this.starMesh.frustumCulled = false
    this.starMesh.renderOrder = 2
  }

  /** 按需扩容并重新绑定星轨实例缓冲（容量倍增以摊薄超大图重建开销）。 */
  private allocateLineBuffers(cap: number): void {
    this.lineCap = cap
    this.lineEndpointsBuf = new Float32Array(cap * 4)
    this.lineColABuf = new Float32Array(cap * 4)
    this.lineColBBuf = new Float32Array(cap * 4)
    this.lineMetaBuf = new Float32Array(cap * 4)

    copyBaseQuad(this.baseQuad, this.lineGeo)
    this.lineEndpointsAttr = new InstancedBufferAttribute(this.lineEndpointsBuf, 4).setUsage(StaticDrawUsage)
    this.lineColAAttr = new InstancedBufferAttribute(this.lineColABuf, 4).setUsage(StaticDrawUsage)
    this.lineColBAttr = new InstancedBufferAttribute(this.lineColBBuf, 4).setUsage(StaticDrawUsage)
    this.lineMetaAttr = new InstancedBufferAttribute(this.lineMetaBuf, 4).setUsage(StaticDrawUsage)

    this.lineGeo.setAttribute('aEndpoints', this.lineEndpointsAttr)
    this.lineGeo.setAttribute('aColorA', this.lineColAAttr)
    this.lineGeo.setAttribute('aColorB', this.lineColBAttr)
    this.lineGeo.setAttribute('aLineMeta', this.lineMetaAttr)
    this.lineGeo.instanceCount = 0
    this.lastLineField = null
  }

  /** 按需扩容并重新绑定恒星静态属性缓冲（`StaticDrawUsage`）与交互状态缓冲（`DynamicDrawUsage`）。 */
  private allocateStarBuffers(cap: number): void {
    this.starCap = cap
    this.starGeomBuf = new Float32Array(cap * 4)
    this.starGlowBuf = new Float32Array(cap * 4)
    this.starTintBuf = new Float32Array(cap * 4)
    this.starStateBuf = new Float32Array(cap * 4)

    copyBaseQuad(this.baseQuad, this.starGeo)
    this.starGeomAttr = new InstancedBufferAttribute(this.starGeomBuf, 4).setUsage(StaticDrawUsage)
    this.starGlowAttr = new InstancedBufferAttribute(this.starGlowBuf, 4).setUsage(StaticDrawUsage)
    this.starTintAttr = new InstancedBufferAttribute(this.starTintBuf, 4).setUsage(StaticDrawUsage)
    this.starStateAttr = new InstancedBufferAttribute(this.starStateBuf, 4).setUsage(DynamicDrawUsage)

    this.starGeo.setAttribute('aStarGeom', this.starGeomAttr)
    this.starGeo.setAttribute('aStarGlow', this.starGlowAttr)
    this.starGeo.setAttribute('aStarTint', this.starTintAttr)
    this.starGeo.setAttribute('aStarState', this.starStateAttr)
    this.starGeo.instanceCount = 0
    this.lastStarField = null
  }

  prepareForPrecompile(): void {
    this.dustMesh.visible = true
    this.meteorMesh.visible = true
    this.lineMesh.visible = true
    this.starMesh.visible = true
    this.distantGeo.instanceCount = 1
    this.dustGeo.instanceCount = 1
    this.meteorGeo.instanceCount = 1
    this.lineGeo.instanceCount = 1
    this.starGeo.instanceCount = 1
  }

  invalidateCaches(): void {
    this.lastDustField = null
    this.lastLineField = null
    this.lastStarField = null
  }

  syncAll(field: GalaxyField, selectedIds: ReadonlySet<string>): void {
    // 取三层中最小的分块跨度。两侧预留相邻星群跨界的空间，防止拖拽时星点突然出现。
    const { x: width, y: height } = this.uniforms.uRes.value
    const zoom = this.uniforms.uView.value.z
    const span = STAR_TILE_SIZE * Math.min(1, (zoom * 5) ** STAR_TILE_ZOOM_POWER)
    this.distantColumns.value = Math.ceil(width / span) + 3
    this.distantGeo.instanceCount = this.distantColumns.value * (Math.ceil(height / span) + 3) * STARS_PER_TILE

    this.meteorGeo.instanceCount = METEOR_SLOT_COUNT
    this.meteorMesh.visible = true
    this.syncDust(field)
    this.syncLines(field)
    this.syncStars(field, selectedIds)
  }

  private syncDust(field: GalaxyField): void {
    if (this.lastDustField === field) {
      this.dustGeo.instanceCount = this.cachedDustCount
      this.dustMesh.visible = this.cachedDustCount > 0
      return
    }

    // 同一工作台内复用种子，增删节点时保留原有星群。
    const rng = createMulberry32(this.dustSeed)
    let count = 0
    let prevU = 0.5
    let prevV = 0.5
    let prevDepthNorm = 0.45

    for (let i = 0; i < BG_DUST_COUNT; i++) {
      let u: number
      let v: number
      let depthNorm: number
      const isCompanion = i > 0 && rng() < 0.3

      if (isCompanion) {
        const ang = rng() * Math.PI * 2
        const dist = 0.011 + Math.pow(rng(), 1.85) * 0.048
        u = fract(prevU + Math.cos(ang) * dist)
        v = fract(prevV + Math.sin(ang) * dist * 1.42)
        depthNorm = Math.min(1, Math.max(0, prevDepthNorm + (rng() - 0.5) * 0.06))
      } else {
        u = rng()
        v = rng()
        depthNorm = Math.pow(rng(), 0.84)
        prevU = u
        prevV = v
        prevDepthNorm = depthNorm
      }

      const depthAlpha = 7 + 72 * Math.pow(depthNorm, 1.6)
      const sMin = BG_TILE_MIN_ZOOM / (1 + depthAlpha * BG_TILE_MIN_ZOOM)
      const refRho = (0.1 / (1 + depthAlpha * 0.1)) / sMin
      const maxRho = (0.16 / (1 + depthAlpha * 0.16)) / sMin

      const magCurve = Math.pow(rng(), 5.2)
      const nearBias = 1 - depthNorm * 0.45
      const isPrimarySkyStar = rng() < 0.3 || magCurve > 0.4
      const emergeSpan = Math.max(0.18, (maxRho - 1.0) * 0.82)
      const emergeRho = isPrimarySkyStar ? 0.78 : 1.01 + Math.pow(rng(), 1.15) * emergeSpan

      const crossGain = Math.max(0, (magCurve - 0.7) * 3.2)
      const radiusPx = (0.74 + magCurve * 1.72 + rng() * 0.29) * (0.8 + nearBias * 0.28)
      const amp = (0.072 + magCurve * 0.98 + rng() * 0.109) * (0.75 + nearBias * 0.32)
      const phase = rng() * Math.PI * 2
      const twinkleFreq = 0.42 + Math.pow(rng(), 1.15) * 1.65
      const twinkleDepth = 0.18 + rng() * 0.36

      const rangeScale = isCompanion ? 0.72 : 1.0
      const signX = rng() < 0.5 ? -1 : 1
      const signY = rng() < 0.5 ? -1 : 1
      const rangeWx = signX * (8 + rng() * 26) * rangeScale
      const rangeWy = signY * (8 + rng() * 26) * rangeScale
      const wanderFreq = 0.09 + rng() * 0.18
      const base = count * 4

      this.dustPosBuf[base] = u
      this.dustPosBuf[base + 1] = v
      this.dustPosBuf[base + 2] = depthAlpha
      this.dustPosBuf[base + 3] = radiusPx

      this.dustCfgBuf[base] = 0
      this.dustCfgBuf[base + 1] = phase
      this.dustCfgBuf[base + 2] = twinkleFreq
      this.dustCfgBuf[base + 3] = emergeRho

      this.dustExtraBuf[base] = amp
      this.dustExtraBuf[base + 1] = refRho
      this.dustExtraBuf[base + 2] = twinkleDepth
      this.dustExtraBuf[base + 3] = rng()

      this.dustMotionBuf[base] = rangeWx
      this.dustMotionBuf[base + 1] = rangeWy
      this.dustMotionBuf[base + 2] = wanderFreq
      this.dustMotionBuf[base + 3] = crossGain
      count++
    }

    const stars = field.stars
    const lines = field.lines
    if (stars.length > 0) {
      const sparkCount = Math.min(MAX_FLOW_SPARKS, Math.max(36, Math.round(stars.length * 3.12)))
      const defaultDirX = Math.cos(field.bandAngle)
      const defaultDirY = Math.sin(field.bandAngle)

      for (let i = 0; i < sparkCount; i++) {
        let wx = 0
        let wy = 0
        let dirX = defaultDirX
        let dirY = defaultDirY

        if (lines.length > 0 && rng() < 0.68) {
          const line = lines[Math.floor(rng() * lines.length)]!
          const a = stars[line.fromIdx]!
          const b = stars[line.toIdx]!
          const dx = b.worldX - a.worldX
          const dy = b.worldY - a.worldY
          const dist = Math.hypot(dx, dy)
          if (dist > 1e-3) {
            dirX = dx / dist
            dirY = dy / dist
          }
          const t = rng()
          const gauss = (rng() + rng() + rng()) / 3 - 0.5
          const perpJitter = gauss * 310
          const alongJitter = (rng() - 0.5) * 90
          wx = a.worldX + dx * t + dirX * alongJitter - dirY * perpJitter
          wy = a.worldY + dy * t + dirY * alongJitter + dirX * perpJitter
        } else {
          const s = stars[Math.floor(rng() * stars.length)]!
          const ang = rng() * Math.PI * 2
          const rad = Math.pow(rng(), 0.75) * (85 + rng() * 145)
          wx = s.worldX + Math.cos(ang) * rad
          wy = s.worldY + Math.sin(ang) * rad
        }

        const dirJitterAngle = (rng() - 0.5) * 0.42
        const cosJ = Math.cos(dirJitterAngle)
        const sinJ = Math.sin(dirJitterAngle)
        const jDirX = dirX * cosJ - dirY * sinJ
        const jDirY = dirX * sinJ + dirY * cosJ

        const mag = Math.pow(rng(), 2.2)
        const driftWorld = 110 + rng() * 250
        const sparkAlpha = -0.22 + Math.pow(rng(), 1.1) * 0.68
        const base = count * 4

        this.dustPosBuf[base] = wx
        this.dustPosBuf[base + 1] = wy
        this.dustPosBuf[base + 2] = jDirX * driftWorld
        this.dustPosBuf[base + 3] = jDirY * driftWorld

        this.dustCfgBuf[base] = 2 + sparkAlpha
        this.dustCfgBuf[base + 1] = rng()
        this.dustCfgBuf[base + 2] = 0.7 + mag * 0.8 + rng() * 0.26
        this.dustCfgBuf[base + 3] = 1.4 + rng() * 2.8

        this.dustExtraBuf[base] = 0.07 + mag * 0.18
        this.dustExtraBuf[base + 1] = 0.04 + rng() * 0.055
        this.dustExtraBuf[base + 2] = 0.25 + rng() * 0.45
        this.dustExtraBuf[base + 3] = rng()

        this.dustMotionBuf[base] = 0
        this.dustMotionBuf[base + 1] = 0
        this.dustMotionBuf[base + 2] = 0
        this.dustMotionBuf[base + 3] = 0.22
        count++
      }
    }

    this.cachedDustCount = count
    this.dustGeo.instanceCount = count
    this.dustMesh.visible = count > 0
    this.dustPosAttr.needsUpdate = true
    this.dustCfgAttr.needsUpdate = true
    this.dustExtraAttr.needsUpdate = true
    this.dustMotionAttr.needsUpdate = true
    this.lastDustField = field
  }

  private syncLines(field: GalaxyField): void {
    if (this.lastLineField === field) {
      this.lineGeo.instanceCount = this.cachedLineCount
      this.lineMesh.visible = this.cachedLineCount > 0
      return
    }
    const stars = field.stars
    const lines = field.lines
    if (lines.length > this.lineCap) {
      this.allocateLineBuffers(Math.max(this.lineCap * 2, lines.length + 64))
    }

    let lineCount = 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const a = stars[line.fromIdx]!
      const b = stars[line.toIdx]!
      const colA = PALETTE_GLOW[line.fromPalette]!
      const colB = PALETTE_GLOW[line.toPalette]!
      const base = lineCount * 4

      this.lineEndpointsBuf[base] = a.worldX
      this.lineEndpointsBuf[base + 1] = a.worldY
      this.lineEndpointsBuf[base + 2] = b.worldX
      this.lineEndpointsBuf[base + 3] = b.worldY

      this.lineColABuf[base] = colA[0]
      this.lineColABuf[base + 1] = colA[1]
      this.lineColABuf[base + 2] = colA[2]
      this.lineColABuf[base + 3] = 0

      this.lineColBBuf[base] = colB[0]
      this.lineColBBuf[base + 1] = colB[1]
      this.lineColBBuf[base + 2] = colB[2]
      this.lineColBBuf[base + 3] = 0

      this.lineMetaBuf[base] = line.fromStage
      this.lineMetaBuf[base + 1] = a.clearance
      this.lineMetaBuf[base + 2] = line.jitter
      this.lineMetaBuf[base + 3] = b.clearance
      lineCount++
    }

    this.cachedLineCount = lineCount
    this.lineGeo.instanceCount = lineCount
    this.lineMesh.visible = lineCount > 0
    if (lineCount > 0) {
      this.lineEndpointsAttr.needsUpdate = true
      this.lineColAAttr.needsUpdate = true
      this.lineColBAttr.needsUpdate = true
      this.lineMetaAttr.needsUpdate = true
    }
    this.lastLineField = field
  }

  private syncStars(field: GalaxyField, selectedIds: ReadonlySet<string>): void {
    const stars = field.stars
    const fieldChanged = this.lastStarField !== field
    const selectedKey = serializeSelectedIds(selectedIds)
    if (!fieldChanged && this.lastSelectedKey === selectedKey) {
      this.starGeo.instanceCount = this.cachedStarCount
      this.starMesh.visible = this.cachedStarCount > 0
      return
    }

    if (fieldChanged && stars.length > this.starCap) {
      this.allocateStarBuffers(Math.max(this.starCap * 2, stars.length + 64))
    }

    const starCount = stars.length
    for (let i = 0; i < starCount; i++) {
      const s = stars[i]!
      const base = i * 4
      const roleCode = s.role === 'output' ? 2 : s.role === 'input' ? 1 : 0

      if (fieldChanged) {
        const glow = PALETTE_GLOW[s.paletteIdx]!
        const tint = PALETTE_TINT[s.paletteIdx]!
        this.starGeomBuf[base] = s.worldX
        this.starGeomBuf[base + 1] = s.worldY
        this.starGeomBuf[base + 2] = s.spriteRadius * 1.15
        this.starGeomBuf[base + 3] = s.clearance

        this.starGlowBuf[base] = glow[0]
        this.starGlowBuf[base + 1] = glow[1]
        this.starGlowBuf[base + 2] = glow[2]
        this.starGlowBuf[base + 3] = s.twinkleSpeed

        this.starTintBuf[base] = tint[0]
        this.starTintBuf[base + 1] = tint[1]
        this.starTintBuf[base + 2] = tint[2]
        this.starTintBuf[base + 3] = 1
      }

      this.starStateBuf[base] = s.magnitude
      this.starStateBuf[base + 1] = roleCode
      this.starStateBuf[base + 2] = selectedIds.has(s.id) ? 1 : 0
      this.starStateBuf[base + 3] = s.phase
    }

    this.cachedStarCount = starCount
    this.starGeo.instanceCount = starCount
    this.starMesh.visible = starCount > 0
    if (starCount > 0) {
      if (fieldChanged) {
        this.starGeomAttr.needsUpdate = true
        this.starGlowAttr.needsUpdate = true
        this.starTintAttr.needsUpdate = true
      }
      this.starStateAttr.needsUpdate = true
    }
    this.lastStarField = field
    this.lastSelectedKey = selectedKey
  }

  /** 释放五个多实例渲染通道的全部几何体与材质 GPU 资源。 */
  dispose(): void {
    this.distantGeo.dispose()
    this.distantMat.dispose()
    this.dustGeo.dispose()
    this.meteorGeo.dispose()
    this.lineGeo.dispose()
    this.starGeo.dispose()
    this.dustMat.dispose()
    this.meteorMat.dispose()
    this.lineMat.dispose()
    this.starMat.dispose()
  }
}
