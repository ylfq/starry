/**
 * Three.js WebGPU `0.187.0` 材质光学原语适配层。
 * 直接复用 `three/tsl` 已导出的无状态纯函数 BSDF 原语（`DFGLUT`、`EnvironmentBRDF`、`F_Schlick`、`Schlick_to_F0`、
 * `BRDF_Lambert`、`BRDF_EON`、`EON_DirectionalAlbedo`、`D_GGX`、`V_GGX_SmithCorrelated` 及各向异性微表面函数），
 * 仅对 Three.js 内部强耦合全局单例 `PropertyNode` 或未独立导出的光学子层（各向异性切线帧、多重散射、Belcour 虹彩、
 * Charlie 丝绒光泽、透射衰减、Blinn-Phong 与卡通色阶）提供纯局部值传递封装，支持多材质自由混编与 MRT 多目标输出。
 */

import {
  abs,
  BRDF_EON,
  BRDF_Lambert,
  clamp,
  cos,
  D_GGX,
  D_GGX_Anisotropic,
  dFdx,
  dFdy,
  DFGLUT,
  element,
  EnvironmentBRDF,
  EON_DirectionalAlbedo,
  exp,
  F_Schlick,
  float,
  fwidth,
  length,
  log,
  mat3,
  max,
  min,
  mix,
  normalViewGeometry,
  pow,
  pow2,
  refract,
  Schlick_to_F0,
  select,
  sin,
  smoothstep,
  sqrt,
  uint,
  V_GGX_SmithCorrelated,
  V_GGX_SmithCorrelated_Anisotropic,
  vec2,
  vec3,
  wgslFn,
} from 'three/tsl'
import type { Node } from 'three/webgpu'

const EPS = 1e-6
const PI = Math.PI
const RECIPROCAL_PI = 1 / Math.PI

const floatOf = float as unknown as (v: Node | number) => Node<'float'>
const selectVec2 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec2'>
const selectVec3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>

const wgslDpdxFine = wgslFn<{ v: Node }>('fn starry_dpdx_fine(v: f32) -> f32 { return dpdxFine(v); }')
const wgslDpdyFine = wgslFn<{ v: Node }>('fn starry_dpdy_fine(v: f32) -> f32 { return dpdyFine(v); }')
const wgslDpdxFineVec3 = wgslFn<{ v: Node }>(
  'fn starry_dpdx_fine3(v: vec3<f32>) -> vec3<f32> { return dpdxFine(v); }',
)
const wgslDpdyFineVec3 = wgslFn<{ v: Node }>(
  'fn starry_dpdy_fine3(v: vec3<f32>) -> vec3<f32> { return dpdyFine(v); }',
)

/** 单像素细粒度水平屏幕偏导（WGSL `dpdxFine`，消除默认 `dpdx` 在 2×2 像素块上的阶梯锯齿）。 */
export function dpdxFineFloat(v: Node): Node<'float'> {
  return wgslDpdxFine({ v: floatOf(v) }) as unknown as Node<'float'>
}

/** 单像素细粒度垂直屏幕偏导（WGSL `dpdyFine`，消除默认 `dpdy` 在 2×2 像素块上的阶梯锯齿）。 */
export function dpdyFineFloat(v: Node): Node<'float'> {
  return wgslDpdyFine({ v: floatOf(v) }) as unknown as Node<'float'>
}

/** 单像素细粒度三维向量水平屏幕偏导（WGSL `dpdxFine`）。 */
export function dpdxFineVec3(v: Node<'vec3'>): Node<'vec3'> {
  return wgslDpdxFineVec3({ v }) as unknown as Node<'vec3'>
}

/** 单像素细粒度三维向量垂直屏幕偏导（WGSL `dpdyFine`）。 */
export function dpdyFineVec3(v: Node<'vec3'>): Node<'vec3'> {
  return wgslDpdyFineVec3({ v }) as unknown as Node<'vec3'>
}
const selectFloat = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>
const matCol = element as unknown as (m: Node, idx: Node) => Node<'vec4'>
const schlickToF0Native = Schlick_to_F0 as unknown as (args: {
  f: Node
  f90: Node
  dotVH: Node
}) => Node<'vec3'>

// ── 1. 复用 `three/tsl` 原生 16×16 RG16F `DFGLUT` 与 `EnvironmentBRDF` ──

/** 采样 Three.js 内置 16×16 `DFGLUT` 预积分表，返回 `(scale, bias)` 二维系数。 */
export function sampleDfgLut(roughness: Node<'float'>, dotNV: Node<'float'>): Node<'vec2'> {
  return DFGLUT({ roughness, dotNV }) as unknown as Node<'vec2'>
}

/** 计算环境镜面反射 BRDF 积分权重（支持复用预先采样的 `DFGLUT` 结果以避免重复查表）。 */
export function environmentBrdf(
  dotNV: Node<'float'>,
  specularColor: Node<'vec3'>,
  specularF90: Node<'float'>,
  roughness: Node<'float'>,
  preSampledDfg?: Node<'vec2'>,
): Node<'vec3'> {
  if (!preSampledDfg) {
    return EnvironmentBRDF({ dotNV, specularColor, specularF90, roughness }) as unknown as Node<'vec3'>
  }
  return specularColor.mul(preSampledDfg.x).add(vec3(specularF90).mul(preSampledDfg.y))
}

// ── 2. 粗糙度几何与着色法线高光抗锯齿 (getGeometryRoughness + Tokuyoshi/Kaplanyan Specular AA) ──

/** 计算融合几何粗糙度与着色法线屏幕方差滤波后的有效粗糙度，抑制高光锯齿闪烁。 */
export function getThreeRoughness(
  roughnessInput: Node<'float'>,
  is3DFragment: boolean,
  geomNormalView?: Node<'vec3'>,
  shadingNormalView?: Node<'vec3'>,
): Node<'float'> {
  if (!is3DFragment) {
    return clamp(roughnessInput.max(0.045), 0.045, 1.0)
  }
  const refNormal = geomNormalView ?? normalViewGeometry
  const dxy = max(abs(dFdx(refNormal)), abs(dFdy(refNormal)))
  const geometryRoughness = max(max(dxy.x, dxy.y), dxy.z)
  let effective = min(roughnessInput.max(0.045).add(geometryRoughness), 1.0)

  // 对法线/凹凸贴图扰动后的着色法线执行屏幕空间方差滤波，抑制高频棱边金属高光锯齿且不钝化平坦表面
  if (shadingNormalView) {
    const dnX = wgslDpdxFineVec3({ v: shadingNormalView }) as unknown as Node<'vec3'>
    const dnY = wgslDpdyFineVec3({ v: shadingNormalView }) as unknown as Node<'vec3'>
    const variance = min(dnX.dot(dnX).add(dnY.dot(dnY)).mul(0.25), 0.18)
    effective = clamp(sqrt(effective.mul(effective).add(variance)), 0.045, 1.0)
  }
  return effective
}

// ── 3. 直接复用 `three/tsl` 原生 `F_Schlick`、`Schlick_to_F0`、`BRDF_Lambert`、`BRDF_EON` ──

/** 向量版 Schlick 菲涅尔近似（`F0 + (F90 - F0) * (1 - dotVH)^5`）。 */
export function fSchlickVec3(f0: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>): Node<'vec3'> {
  return F_Schlick({ f0, f90, dotVH }) as unknown as Node<'vec3'>
}

/** 标量版 Schlick 菲涅尔近似（用于单通道介质反射如清漆层与薄膜外界面）。 */
export function fSchlickFloat(f0: Node<'float'>, f90: Node<'float'>, dotVH: Node<'float'>): Node<'float'> {
  return F_Schlick({ f0, f90, dotVH }) as unknown as Node<'float'>
}

/** 由掠射角反射率反推垂直入射基准反射率 `F0`（用于薄膜虹彩与多层能量守恒计算）。 */
export function schlickToF0(f: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>): Node<'vec3'> {
  return schlickToF0Native({ f, f90, dotVH })
}

/** 标准兰伯特漫反射 BRDF（`diffuseColor / π`）。 */
export function brdfLambert(diffuseColor: Node<'vec3'>): Node<'vec3'> {
  return BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>
}

/** 能量守恒 Oren-Nayar（EON）粗糙漫反射直接光 BRDF。 */
export function brdfEon(
  lightDirection: Node<'vec3'>,
  diffuseColor: Node<'vec3'>,
  roughness: Node<'float'>,
  nView: Node<'vec3'>,
  vView: Node<'vec3'>,
): Node<'vec3'> {
  return BRDF_EON({
    lightDirection,
    diffuseColor,
    roughness,
    normalView: nView,
    viewDirection: vView,
  })
}

/** EON 漫反射模型的方向性反照率（用于 IBL 间接漫反射能量加权）。 */
export function eonDirectionalAlbedo(
  diffuseColor: Node<'vec3'>,
  roughness: Node<'float'>,
  dotNV: Node<'float'>,
): Node<'vec3'> {
  return EON_DirectionalAlbedo({ diffuseColor, roughness, dotNV })
}

// ── 4. 复用 `D_GGX*` 与 `V_GGX_SmithCorrelated*` 组合无全局状态的各向同性/各向异性 GGX ──

/** 局部各向异性微表面切线标架与弯曲环境反射法线。 */
export interface AnisotropyFrame {
  readonly strength: Node<'float'>
  readonly alphaT: Node<'float'>
  readonly tView: Node<'vec3'>
  readonly bView: Node<'vec3'>
  readonly bentNormalView: Node<'vec3'>
}

/** 构造与 `MeshPhysicalNodeMaterial.setupVariants` + `AccessorsUtils.bentNormalView` 一致的局部各向异性切线帧。 */
export function buildAnisotropyFrame(
  anisotropyStrength: Node<'float'>,
  anisotropyRotation: Node<'float'>,
  roughness: Node<'float'>,
  nView: Node<'vec3'>,
  tBase: Node<'vec3'>,
  bBase: Node<'vec3'>,
  vView: Node<'vec3'>,
): AnisotropyFrame {
  const rawVec = vec2(cos(anisotropyRotation), sin(anisotropyRotation)).mul(anisotropyStrength)
  const len = length(rawVec)
  const dir = selectVec2(len.equal(0.0), vec2(1.0, 0.0), rawVec.div(max(len, EPS)))
  const strength = len.saturate()
  const alphaT = mix(pow2(roughness), float(1.0), pow2(strength))
  const tView = tBase.mul(dir.x).add(bBase.mul(dir.y)).normalize()
  const bView = bBase.mul(dir.x).sub(tBase.mul(dir.y)).normalize()

  const bentRaw = bView.cross(vView).cross(bView)
  const bentLen = length(bentRaw)
  let bent = selectVec3(bentLen.greaterThan(EPS), bentRaw.div(max(bentLen, EPS)), nView)
  const weight = pow2(pow2(strength.mul(roughness.oneMinus()).oneMinus()))
  bent = mix(bent, nView, weight).normalize()

  return { strength, alphaT, tView, bView, bentNormalView: bent }
}

/** 局部值传递版微表面 GGX 镜面反射 BRDF（兼容各向同性/各向异性及薄膜干涉菲涅尔混合）。 */
export function brdfGgx(params: {
  lightDirection: Node<'vec3'>
  nView: Node<'vec3'>
  vView: Node<'vec3'>
  f0: Node<'vec3'>
  f90: Node<'float'>
  roughness: Node<'float'>
  iridescenceWeight?: Node<'float'> | undefined
  iridescenceFresnel?: Node<'vec3'> | undefined
  anisotropy?: AnisotropyFrame | undefined
}): Node<'vec3'> {
  const { lightDirection, nView, vView, f0, f90, roughness, iridescenceWeight, iridescenceFresnel, anisotropy } = params
  const alpha = pow2(roughness.max(0.045))
  const halfDir = lightDirection.add(vView).normalize()

  const dotNL = nView.dot(lightDirection).clamp()
  const dotNV = nView.dot(vView).clamp()
  const dotNH = nView.dot(halfDir).clamp()
  const dotVH = vView.dot(halfDir).clamp()

  let F = fSchlickVec3(f0, f90, dotVH)
  if (iridescenceWeight && iridescenceFresnel) {
    F = mix(F, iridescenceFresnel, iridescenceWeight)
  }

  let V: Node<'float'>
  let D: Node<'float'>
  if (anisotropy) {
    const dotTL = anisotropy.tView.dot(lightDirection)
    const dotTV = anisotropy.tView.dot(vView)
    const dotTH = anisotropy.tView.dot(halfDir)
    const dotBL = anisotropy.bView.dot(lightDirection)
    const dotBV = anisotropy.bView.dot(vView)
    const dotBH = anisotropy.bView.dot(halfDir)
    const clampedAlphaT = max(anisotropy.alphaT, alpha)
    V = V_GGX_SmithCorrelated_Anisotropic({
      alphaT: clampedAlphaT,
      alphaB: alpha,
      dotTV,
      dotBV,
      dotTL,
      dotBL,
      dotNV,
      dotNL,
    }) as unknown as Node<'float'>
    D = D_GGX_Anisotropic({ alphaT: clampedAlphaT, alphaB: alpha, dotNH, dotTH, dotBH }) as unknown as Node<'float'>
  } else {
    V = V_GGX_SmithCorrelated({ alpha, dotNL, dotNV }) as unknown as Node<'float'>
    D = D_GGX({ alpha, dotNH }) as unknown as Node<'float'>
  }

  return F.mul(V).mul(D)
}

// ── 5. Fdez-Agüera 多重散射能量守恒 (PhysicalLightingModel.computeMultiscattering) ──

/** 计算 Fdez-Agüera 单次/多次散射镜面能量分解，弥补高粗糙度金属与电介质的能量损失。 */
export function computeMultiscattering(
  dfg: Node<'vec2'>,
  specularF90: Node<'float'>,
  f0: Node<'vec3'>,
  iridescenceWeight?: Node<'float'>,
  iridescenceF0?: Node<'vec3'>,
): { singleScatter: Node<'vec3'>; multiScatter: Node<'vec3'> } {
  const Fr = iridescenceWeight && iridescenceF0 ? mix(f0, iridescenceF0, iridescenceWeight) : f0
  const FssEss = Fr.mul(dfg.x).add(vec3(specularF90).mul(dfg.y))
  const Ess = dfg.x.add(dfg.y)
  const Ems = Ess.oneMinus()
  const Favg = Fr.add(Fr.oneMinus().mul(0.047619)) // 1 / 21
  const Fms = FssEss.mul(Favg).div(max(Ems.mul(Favg).oneMinus(), EPS))
  return {
    singleScatter: FssEss,
    multiScatter: Fms.mul(Ems),
  }
}

// ── 6. Belcour 2017 傅里叶空间 XYZ 薄膜干涉虹彩 (PhysicalLightingModel.evalIridescence) ──

const XYZ_TO_REC709 = mat3(
  3.2404542, -1.5371385, -0.4985314,
  -0.969266, 1.8760108, 0.041556,
  0.0556434, -0.2040259, 1.0572252,
)

function fresnel0ToIor(fresnel0: Node<'vec3'>): Node<'vec3'> {
  const sqrtF0 = sqrt(fresnel0)
  return vec3(1.0).add(sqrtF0).div(max(vec3(1.0).sub(sqrtF0), vec3(1e-4)))
}

function iorToFresnel0Vec3(transmittedIor: Node<'vec3'>, incidentIor: Node<'float'>): Node<'vec3'> {
  const inc = vec3(incidentIor)
  return pow2(transmittedIor.sub(inc).div(transmittedIor.add(inc)))
}

function iorToFresnel0Float(transmittedIor: Node<'float'>, incidentIor: Node<'float'>): Node<'float'> {
  return pow2(transmittedIor.sub(incidentIor).div(transmittedIor.add(incidentIor)))
}

function evalSensitivity(opd: Node<'float'>, shift: Node<'vec3'>): Node<'vec3'> {
  const phase = opd.mul(2.0 * PI * 1.0e-9)
  const val = vec3(5.4856e-13, 4.4201e-13, 5.2481e-13)
  const pos = vec3(1.681e6, 1.7953e6, 2.2084e6)
  const variance = vec3(4.3278e9, 9.3046e9, 6.6121e9)

  const xLobe = float(9.747e-14 * Math.sqrt(2.0 * PI * 4.5282e9))
    .mul(cos(phase.mul(2.2399e6).add(shift.x)))
    .mul(exp(pow2(phase).mul(-4.5282e9)))

  let xyz = val
    .mul(sqrt(variance.mul(2.0 * PI)))
    .mul(cos(pos.mul(phase).add(shift)))
    .mul(exp(pow2(phase).negate().mul(variance)))
  xyz = vec3(xyz.x.add(xLobe), xyz.y, xyz.z).div(1.0685e-7)

  return XYZ_TO_REC709.mul(xyz) as unknown as Node<'vec3'>
}

/** Belcour 2017 傅里叶空间薄膜干涉虹彩求值，输出 Rec.709 线性反射光谱调制因子。 */
export function evalThreeIridescence(
  outsideIOR: Node<'float'>,
  eta2: Node<'float'>,
  cosTheta1: Node<'float'>,
  thinFilmThickness: Node<'float'>,
  baseF0: Node<'vec3'>,
): Node<'vec3'> {
  const iridIOR = mix(outsideIOR, eta2, smoothstep(0.0, 0.03, thinFilmThickness))
  const sinTheta2Sq = pow2(outsideIOR.div(max(iridIOR, 1e-4))).mul(pow2(cosTheta1).oneMinus())
  const cosTheta2Sq = sinTheta2Sq.oneMinus()
  const cosTheta2 = sqrt(max(cosTheta2Sq, 0.0))

  const R0 = iorToFresnel0Float(iridIOR, outsideIOR)
  const R12 = fSchlickFloat(R0, float(1.0), cosTheta1)
  const T121 = R12.oneMinus()
  const phi12 = selectFloat(iridIOR.lessThan(outsideIOR), float(PI), float(0.0))
  const phi21 = float(PI).sub(phi12)

  const baseIOR = fresnel0ToIor(clamp(baseF0, 0.0, 0.9999))
  const R1 = iorToFresnel0Vec3(baseIOR, iridIOR)
  const R23 = fSchlickVec3(R1, float(1.0), cosTheta2)
  const phi23 = vec3(
    selectFloat(baseIOR.x.lessThan(iridIOR), float(PI), float(0.0)),
    selectFloat(baseIOR.y.lessThan(iridIOR), float(PI), float(0.0)),
    selectFloat(baseIOR.z.lessThan(iridIOR), float(PI), float(0.0)),
  )

  const opd = iridIOR.mul(thinFilmThickness).mul(cosTheta2).mul(2.0)
  const phi = vec3(phi21).add(phi23)

  const R123 = clamp(R23.mul(R12), 1e-5, 0.9999)
  const r123 = sqrt(R123)
  const Rs = R23.mul(pow2(T121)).div(vec3(1.0).sub(R123))

  const C0 = Rs.add(R12)
  const CmBase = Rs.sub(T121)

  const Cm1 = CmBase.mul(r123)
  const Sm1 = evalSensitivity(opd, phi).mul(2.0)
  const Cm2 = Cm1.mul(r123)
  const Sm2 = evalSensitivity(opd.mul(2.0), phi.mul(2.0)).mul(2.0)

  const I = C0.add(Cm1.mul(Sm1)).add(Cm2.mul(Sm2)).max(vec3(0.0))
  return selectVec3(cosTheta2Sq.lessThan(0.0), vec3(1.0), I)
}

// ── 7. Estevez & Kulla 2017 Charlie 丝绒光泽 (局部法线/局部属性版本，解耦 PropertyNode) ──

/** Estevez & Kulla 2017 Charlie 丝绒织物直接光光泽 BRDF。 */
export function brdfSheen(
  lightDirection: Node<'vec3'>,
  nView: Node<'vec3'>,
  vView: Node<'vec3'>,
  sheenColor: Node<'vec3'>,
  sheenRoughness: Node<'float'>,
): Node<'vec3'> {
  const halfDir = lightDirection.add(vView).normalize()
  const dotNL = nView.dot(lightDirection).clamp()
  const dotNV = nView.dot(vView).clamp()
  const dotNH = nView.dot(halfDir).clamp()

  const alpha = pow2(clamp(sheenRoughness, 0.04, 1.0))
  const invAlpha = float(1.0).div(alpha)
  const sin2h = max(pow2(dotNH).oneMinus(), 0.0078125)
  const D = float(2.0).add(invAlpha).mul(pow(sin2h, invAlpha.mul(0.5))).div(2.0 * PI)
  const V = clamp(float(1.0).div(max(float(4.0).mul(dotNL.add(dotNV).sub(dotNL.mul(dotNV))), EPS)), 0.0, 1.0)
  return sheenColor.mul(D.mul(V))
}

/** Charlie 丝绒织物 IBL 间接环境光方向性反照率拟合曲线。 */
export function iblSheenBrdf(
  nView: Node<'vec3'>,
  dirView: Node<'vec3'>,
  sheenRoughness: Node<'float'>,
): Node<'float'> {
  const dotNV = nView.dot(dirView).saturate()
  const r = clamp(sheenRoughness, 0.04, 1.0)
  const r2 = r.mul(r)
  const rInv = r.add(0.1).reciprocal()

  const a = float(-1.9362).add(r.mul(1.0678)).add(r2.mul(0.4573)).sub(rInv.mul(0.8469))
  const b = float(-0.6014).add(r.mul(0.5538)).sub(r2.mul(0.467)).sub(rInv.mul(0.1255))
  return exp(a.mul(dotNV).add(b)).saturate()
}

// ── 8. 透射体积衰减与模型尺度折射向量 (PhysicalLightingModel.js lines 29-92) ──

/** 按折射率（IOR）调制透射背景采样模糊粗糙度（IOR 接近 1 时抑制无意义的模糊扩散）。 */
export function applyIorToRoughness(roughness: Node<'float'>, ior: Node<'float'>): Node<'float'> {
  return roughness.mul(clamp(ior.mul(2.0).sub(2.0), 0.0, 1.0))
}

/** 按比尔-朗伯定律计算光线穿过有色介质后的指数体积透射衰减因子。 */
export function volumeAttenuation(
  transmissionDistance: Node<'float'>,
  attenuationColor: Node<'vec3'>,
  attenuationDistance: Node<'float'>,
): Node<'vec3'> {
  const safeDist = max(attenuationDistance, 1e-4)
  const safeColor = max(attenuationColor, vec3(1e-4))
  const attenuationCoefficient = log(safeColor).negate().div(safeDist)
  const transmittance = exp(attenuationCoefficient.negate().mul(transmissionDistance))
  return selectVec3(attenuationDistance.greaterThan(0.0), transmittance, vec3(1.0))
}

/** 计算结合介质厚度、折射率与模型世界缩放后的体积透射折射偏移向量。 */
export function getVolumeTransmissionRay(
  nWorld: Node<'vec3'>,
  vWorld: Node<'vec3'>,
  thickness: Node<'float'>,
  ior: Node<'float'>,
  modelMatrix: Node | null,
): Node<'vec3'> {
  const refractionVector = refract(vWorld.negate(), nWorld.normalize(), float(1.0).div(max(ior, 1.0001)))
  if (!modelMatrix) {
    return refractionVector.normalize().mul(thickness)
  }
  const modelScale = vec3(
    length(matCol(modelMatrix, uint(0)).xyz),
    length(matCol(modelMatrix, uint(1)).xyz),
    length(matCol(modelMatrix, uint(2)).xyz),
  )
  return refractionVector.normalize().mul(thickness.mul(modelScale))
}

// ── 9. Blinn-Phong 高光与 Basic/Phong 环境混合 (PhongLightingModel.js + BasicLightingModel.js) ──

/** 能量归一化 Blinn-Phong 镜面高光 BRDF（对齐 Three.js `PhongLightingModel`）。 */
export function brdfBlinnPhong(
  lightDirection: Node<'vec3'>,
  nView: Node<'vec3'>,
  vView: Node<'vec3'>,
  specularColor: Node<'vec3'>,
  shininess: Node<'float'>,
): Node<'vec3'> {
  const halfDir = lightDirection.add(vView).normalize()
  const dotNH = nView.dot(halfDir).clamp()
  const dotVH = vView.dot(halfDir).clamp()

  const F = fSchlickVec3(specularColor, float(1.0), dotVH)
  const G = float(0.25)
  const D = shininess.mul(0.5).add(1.0).mul(RECIPROCAL_PI).mul(pow(dotNH, shininess))
  return F.mul(G).mul(D)
}

/** 按 Multiply / Mix / Add 模式将环境反射颜色与基础出射颜色合成。 */
export function applyBasicEnvCombine(
  outgoingLight: Node<'vec3'>,
  envColor: Node<'vec3'>,
  weight: Node<'float'>,
  combineMode: 'multiply' | 'mix' | 'add',
): Node<'vec3'> {
  const w = clamp(weight, 0.0, 1.0)
  if (combineMode === 'multiply') {
    return mix(outgoingLight, outgoingLight.mul(envColor), w)
  }
  if (combineMode === 'add') {
    return outgoingLight.add(envColor.mul(w))
  }
  return mix(outgoingLight, envColor, w)
}

/** 带 `fwidth` 抗锯齿的多阶梯卡通光照衰减映射（对齐 Three.js `MeshToonMaterial`）。 */
export function getToonGradientIrradiance(
  nView: Node<'vec3'>,
  lightDirection: Node<'vec3'>,
  steps: Node<'float'>,
  shadowTint: Node<'vec3'>,
): Node<'vec3'> {
  const dotNL = nView.dot(lightDirection)
  const coord = dotNL.mul(0.5).add(0.5)
  const fw = fwidth(coord).mul(0.5).clamp(0.001, 0.2)

  const twoStepFactor = smoothstep(float(0.7).sub(fw), float(0.7).add(fw), coord)
  const nSteps = max(steps, 2.0)
  const scaled = coord.mul(nSteps)
  const idx = scaled.floor()
  const aa = fwidth(scaled).mul(0.5).clamp(0.002, 0.25)
  const multiStepFactor = idx
    .add(smoothstep(float(0.5).sub(aa), float(0.5).add(aa), scaled.sub(idx)))
    .div(max(nSteps.sub(1.0), 1.0))
    .clamp(0.0, 1.0)

  const t = selectFloat(steps.lessThanEqual(2.01), twoStepFactor, multiStepFactor)
  return mix(shadowTint, vec3(1.0), t)
}
