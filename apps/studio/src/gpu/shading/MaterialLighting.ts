/**
 * 与 Three.js `0.187.0` 六种原生材质（Basic / Lambert / Phong / Toon / Standard / Physical）
 * 光学公式与管线 100% 一致的可组合纯 TSL 着色求值引擎。
 *
 * 复用 `ThreeBsdfPort.ts` 中移植的 `DFGLUT` 与微表面原语，光源定义取自 `StudioLights.ts` 单一真源，
 * 不依赖全局单例 `PropertyNode` 或原生 `MeshXXNodeMaterial`，支持任意多材质节点自由混编并输出至多路 MRT。
 */

import {
  abs,
  bitangentView,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  exp2,
  faceDirection,
  float,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalFlat,
  normalView,
  positionView,
  positionViewDirection,
  pow,
  pow2,
  pow4,
  reflect,
  select,
  smoothstep,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  tangentView,
  unpackRGBToNormal,
  vec3,
} from 'three/tsl'
import { VarNode, type Node, type Vector3 } from 'three/webgpu'
import type { LitSurfaceCommon, MaterialShadeSpec } from '../../graph'
import { STUDIO_KEY_LIGHT, STUDIO_LIGHTS, STUDIO_RIM_LIGHT } from '../core/StudioLights'
import type { EvalStage } from '../types'
import type { AnalyticThumbSphere } from './AnalyticThumbSphere'
import {
  applyBasicEnvCombine,
  applyIorToRoughness,
  brdfBlinnPhong,
  brdfEon,
  brdfGgx,
  brdfLambert,
  brdfSheen,
  buildAnisotropyFrame,
  computeMultiscattering,
  dpdxFineFloat,
  dpdxFineVec3,
  dpdyFineFloat,
  dpdyFineVec3,
  environmentBrdf,
  eonDirectionalAlbedo,
  evalThreeIridescence,
  fSchlickFloat,
  fSchlickVec3,
  getThreeRoughness,
  getToonGradientIrradiance,
  getVolumeTransmissionRay,
  iblSheenBrdf,
  sampleDfgLut,
  schlickToF0,
  volumeAttenuation,
} from './ThreeBsdfPort'

/** 环境贴图 IBL 采样器签名：输入世界空间方向向量与粗糙度 `[0, 1]`，返回线性 HDR 辐射度。 */
export type EnvPmremSampler = (worldDir: Node<'vec3'>, roughness: Node<'float'>) => Node<'vec3'>

const floatOf = float as unknown as (v: Node | number) => Node<'float'>
const selectFloat = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>
const selectVec3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>
const PI = Math.PI
const RECIPROCAL_PI = 1 / PI
const CLEARCOAT_F0 = vec3(0.04)
const CLEARCOAT_F90 = float(1.0)

function toLinearRgb(node: Node): Node<'vec3'> {
  return sRGBTransferEOTF((node as Node<'vec3'>).max(0)) as Node<'vec3'>
}

/** Mikkelsen 表面梯度微凹凸法线扰动（支持任意 2D UV 或 3D 世界坐标程序化标量高度场）。 */
/** 利用屏幕空间细粒度偏导对标量高度场求梯度，沿观察空间切平面微扰表面法线（对应 Three.js `bumpMap`）。 */
function perturbBumpView(
  heightNode: Node,
  bumpScaleNode: Node,
  surfPos: Node<'vec3'>,
  baseNormal: Node<'vec3'>,
): Node<'vec3'> {
  const h = floatOf(heightNode)
  const scale = floatOf(bumpScaleNode)
  const dHx = dpdxFineFloat(h).mul(scale)
  const dHy = dpdyFineFloat(h).mul(scale)

  const vSigmaX = dpdxFineVec3(surfPos)
  const vSigmaY = dpdyFineVec3(surfPos)
  const vN = baseNormal.normalize()

  const r1 = vSigmaY.cross(vN)
  const r2 = vN.cross(vSigmaX)
  const det = vSigmaX.dot(r1).mul(faceDirection)
  const vGrad = det.sign().mul(dHx.mul(r1).add(dHy.mul(r2)))
  return det.abs().max(1e-7).mul(vN).sub(vGrad).normalize()
}

/** 针对当前观察空间法线 `baseN` 对网格切线基底执行 Gram-Schmidt 标准正交化。 */
/** 在观察空间使用几何偏导与 UV 梯度实时构建正交化切线标架（T, B, N）。 */
function buildOrthoTangentFrameView(
  baseN: Node<'vec3'>,
  sphereFrame?: AnalyticThumbSphere,
): { readonly t: Node<'vec3'>; readonly b: Node<'vec3'> } {
  if (sphereFrame) {
    return { t: sphereFrame.tangent, b: sphereFrame.bitangent }
  }
  const rawT = tangentView as unknown as Node<'vec3'>
  const rawB = bitangentView as unknown as Node<'vec3'>
  const projT = rawT.sub(baseN.mul(baseN.dot(rawT)))
  const projLen = length(projT)
  const refUp = selectVec3(abs(baseN.y).lessThan(0.92), vec3(0, 1, 0), vec3(1, 0, 0))
  const fallbackT = refUp.cross(baseN).normalize()
  const t = selectVec3(projLen.greaterThan(1e-4), projT.div(max(projLen, 1e-4)), fallbackT)
  const handedness = selectFloat(baseN.cross(rawT).dot(rawB).lessThan(0.0), float(-1.0), float(1.0))
  const b = baseN.cross(t).mul(handedness).normalize()
  return { t, b }
}

function applyTangentNormal(
  rawNormal: Node,
  scale: Node<'float'>,
  baseNormalView: Node<'vec3'>,
  sphereFrame?: AnalyticThumbSphere,
): Node<'vec3'> {
  const mapN = unpackRGBToNormal(rawNormal as Node<'vec3'>)
  const nx = mapN.x.mul(scale)
  const ny = mapN.y.mul(scale)
  const { t, b } = buildOrthoTangentFrameView(baseNormalView, sphereFrame)
  return t.mul(nx).add(b.mul(ny)).add(baseNormalView.mul(mapN.z)).normalize()
}

/** 汇总折面开关、切线法线贴图与高度凹凸扰动，产出最终观察空间单位着色法线。 */
function resolveShadingNormalView(
  spec: LitSurfaceCommon<Node>,
  baseGeomNormalView: Node<'vec3'>,
  sphereFrame?: AnalyticThumbSphere,
): Node<'vec3'> {
  let n: Node<'vec3'> = baseGeomNormalView
  const scale = spec.normalScale ? floatOf(spec.normalScale) : float(1)

  if (spec.normal) {
    n = applyTangentNormal(spec.normal, scale, baseGeomNormalView, sphereFrame)
  }
  if (spec.height) {
    const bScale = spec.bumpScale ? floatOf(spec.bumpScale) : float(0.25)
    const surfPos = sphereFrame ? sphereFrame.position : positionView
    n = perturbBumpView(spec.height, bScale, surfPos, n)
  }
  return new VarNode(n, null, true) as unknown as Node<'vec3'>
}

function fallbackEnvRadiance(worldDir: Node<'vec3'>, roughness: Node<'float'>): Node<'vec3'> {
  const d = worldDir.normalize()
  const sky = mix(vec3(0.08, 0.09, 0.1), vec3(0.55, 0.62, 0.72), d.y.mul(0.5).add(0.5))
  const keyD = STUDIO_KEY_LIGHT.dir
  const rimD = STUDIO_RIM_LIGHT.dir
  const keyBox = smoothstep(float(0.62), float(0.95), d.dot(vec3(keyD.x, keyD.y, keyD.z))).mul(vec3(3.4, 3.3, 3.1))
  const rimBox = smoothstep(float(0.68), float(0.96), d.dot(vec3(rimD.x, rimD.y, rimD.z))).mul(vec3(1.6, 1.9, 2.3))
  const sharp = sky.add(keyBox).add(rimBox)
  return mix(sharp, sky.mul(1.25), clamp(roughness, 0, 1))
}

/** 采样工作室 HDR PMREM 环境贴图辐射度（无 PMREM 时回退至解析棚拍渐变环境）。 */
function sampleThreeEnvironmentRadiance(
  sampleEnv: EnvPmremSampler,
  vView: Node<'vec3'>,
  radianceNormalView: Node<'vec3'>,
  roughness: Node<'float'>,
  envIntensity: Node<'float'>,
  toWorldDir: (vd: Node<'vec3'>) => Node<'vec3'>,
  retroreflectivityNode?: Node,
): Node<'vec3'> {
  let reflectVec = reflect(vView.negate(), radianceNormalView)
  reflectVec = mix(reflectVec, radianceNormalView, pow4(roughness)).normalize()
  const reflectWorld = toWorldDir(reflectVec)
  let radiance = sampleEnv(reflectWorld, roughness).mul(envIntensity)

  if (retroreflectivityNode) {
    const retroWeight = clamp(floatOf(retroreflectivityNode), 0.0, 1.0)
    const retroVec = mix(vView, radianceNormalView, pow4(roughness)).normalize()
    const retroRadiance = sampleEnv(toWorldDir(retroVec), roughness).mul(envIntensity)
    radiance = mix(radiance, retroRadiance, retroWeight)
  }
  return radiance
}

interface ViewLight {
  readonly dir: Node<'vec3'>
  readonly color: Node<'vec3'>
}

interface LitShadeContext {
  readonly isThumb: boolean
  readonly sphereFrame: AnalyticThumbSphere | undefined
  readonly sampleEnv: EnvPmremSampler
  readonly toWorldDir: (vd: Node<'vec3'>) => Node<'vec3'>
  readonly geomNormalView: Node<'vec3'>
  readonly nView: Node<'vec3'>
  readonly vView: Node<'vec3'>
  readonly dotNV: Node<'float'>
  readonly nWorld: Node<'vec3'>
  readonly diffuseColor: Node<'vec3'>
  readonly emissive: Node<'vec3'>
  readonly ambientOcclusion: Node<'float'>
  readonly envIntensity: Node<'float'>
  readonly lights: readonly [ViewLight, ViewLight]
  readonly iblIrradiance: Node<'vec3'>
}

/** `MeshBasicMaterial` 对应着色实现（无光照直出 + 环境反射 Multiply/Mix/Add 合成）。 */
function shadeBasic(
  spec: Extract<MaterialShadeSpec<Node>, { model: 'basic' }>,
  isThumb: boolean,
  sampleEnv: EnvPmremSampler,
  toWorldDir: (vd: Node<'vec3'>) => Node<'vec3'>,
  sphereFrame?: AnalyticThumbSphere,
): Node {
  const diffuseLinear = toLinearRgb(spec.baseColor)
  const ao = spec.ao ? clamp(floatOf(spec.ao), 0.0, 1.0) : float(1.0)
  let outgoing = diffuseLinear.mul(ao)

  if (spec.reflectivity) {
    const nV = sphereFrame ? sphereFrame.normal : normalView.normalize()
    const vV = sphereFrame ? sphereFrame.viewDir : positionViewDirection.normalize()
    const rWorld = toWorldDir(reflect(vV.negate(), nV))
    const basicEnvScale = spec.envMapIntensity ? max(floatOf(spec.envMapIntensity), 0.0) : float(1.0)
    const envColor = sampleEnv(rWorld, float(0.045)).mul(basicEnvScale)
    outgoing = applyBasicEnvCombine(outgoing, envColor, floatOf(spec.reflectivity), spec.envCombine ?? 'multiply')
  }

  if (isThumb) {
    const srgbOut = spec.reflectivity
      ? (sRGBTransferOETF(outgoing.div(outgoing.add(vec3(1.0)))) as Node<'vec3'>)
      : (sRGBTransferOETF(outgoing.clamp(0.0, 1.0)) as Node<'vec3'>)
    return new VarNode(srgbOut, null, true)
  }
  return new VarNode(outgoing, null, true)
}

/** `MeshLambertMaterial` 对应着色实现（三点棚拍直接兰伯特漫反射 + IBL 漫反射辐照度）。 */
function shadeLambert(
  spec: Extract<MaterialShadeSpec<Node>, { model: 'lambert' }>,
  ctx: LitShadeContext,
): Node<'vec3'> {
  let directDiffuse: Node<'vec3'> = vec3(0.0)
  const lambertTerm = brdfLambert(ctx.diffuseColor)
  for (const light of ctx.lights) {
    const dotNL = clamp(ctx.nView.dot(light.dir), 0.0, 1.0)
    directDiffuse = directDiffuse.add(light.color.mul(dotNL).mul(lambertTerm))
  }
  const indirectDiffuse = ctx.iblIrradiance.mul(lambertTerm).mul(ctx.ambientOcclusion)
  let out = directDiffuse.add(indirectDiffuse)

  if (spec.reflectivity) {
    const envColor = ctx.sampleEnv(ctx.toWorldDir(reflect(ctx.vView.negate(), ctx.nView)), float(0.045)).mul(ctx.envIntensity)
    out = applyBasicEnvCombine(out, envColor, floatOf(spec.reflectivity), spec.envCombine ?? 'multiply')
  }
  return out.add(ctx.emissive)
}

/** `MeshPhongMaterial` 对应着色实现（兰伯特漫反射 + 归一化 Blinn-Phong 高光 + 环境反射）。 */
function shadePhong(
  spec: Extract<MaterialShadeSpec<Node>, { model: 'phong' }>,
  ctx: LitShadeContext,
): Node<'vec3'> {
  const specColor = toLinearRgb(spec.specular)
  const shininess = max(floatOf(spec.shininess), 1e-4)
  const specStrength = spec.specularStrength ? clamp(floatOf(spec.specularStrength), 0.0, 1.0) : float(1.0)
  const lambertTerm = brdfLambert(ctx.diffuseColor)

  let directDiffuse: Node<'vec3'> = vec3(0.0)
  let directSpecular: Node<'vec3'> = vec3(0.0)
  for (const light of ctx.lights) {
    const dotNL = clamp(ctx.nView.dot(light.dir), 0.0, 1.0)
    const irradiance = light.color.mul(dotNL)
    directDiffuse = directDiffuse.add(irradiance.mul(lambertTerm))
    directSpecular = directSpecular.add(
      irradiance.mul(brdfBlinnPhong(light.dir, ctx.nView, ctx.vView, specColor, shininess)).mul(specStrength),
    )
  }
  const indirectDiffuse = ctx.iblIrradiance.mul(lambertTerm).mul(ctx.ambientOcclusion)
  let out = directDiffuse.add(indirectDiffuse).add(directSpecular)

  const envColor = ctx.sampleEnv(ctx.toWorldDir(reflect(ctx.vView.negate(), ctx.nView)), float(0.045)).mul(ctx.envIntensity)
  out = applyBasicEnvCombine(out, envColor, specStrength.mul(floatOf(spec.reflectivity)), spec.envCombine ?? 'mix')
  return out.add(ctx.emissive)
}

/** `MeshToonMaterial` 对应着色实现（抗锯齿多阶梯卡通色带阴影 + 环境补光）。 */
function shadeToon(
  spec: Extract<MaterialShadeSpec<Node>, { model: 'toon' }>,
  ctx: LitShadeContext,
): Node<'vec3'> {
  const shadowTint = toLinearRgb(spec.shadowTint)
  const steps = floatOf(spec.steps)
  const rimStrength = max(floatOf(spec.rimStrength), 0.0)
  const lambertTerm = brdfLambert(ctx.diffuseColor)

  let directDiffuse: Node<'vec3'> = vec3(0.0)
  for (const light of ctx.lights) {
    const gradIrradiance = getToonGradientIrradiance(ctx.nView, light.dir, steps, shadowTint).mul(light.color)
    directDiffuse = directDiffuse.add(gradIrradiance.mul(lambertTerm))
  }
  const indirectDiffuse = ctx.iblIrradiance.mul(lambertTerm).mul(ctx.ambientOcclusion)
  const rimFill = smoothstep(float(0.62), float(0.92), ctx.dotNV.oneMinus())
    .mul(ctx.nView.dot(ctx.lights[1].dir).mul(0.5).add(0.5))
    .mul(rimStrength)
    .mul(ctx.lights[1].color)

  return directDiffuse.add(indirectDiffuse).add(rimFill).add(ctx.emissive)
}

/** `MeshStandardMaterial` / `MeshPhysicalMaterial` 统一 PBR 着色核心（含 EON 漫反射、各向异性 GGX、多重散射、虹彩、清漆、丝绒与透射色散）。 */
function shadePbr(
  spec: Extract<MaterialShadeSpec<Node>, { model: 'standard' | 'physical' }>,
  ctx: LitShadeContext,
): Node<'vec3'> {
  const {
    isThumb,
    sphereFrame,
    sampleEnv,
    toWorldDir,
    geomNormalView,
    nView,
    vView,
    dotNV,
    nWorld,
    diffuseColor,
    emissive,
    ambientOcclusion,
    envIntensity,
    lights,
    iblIrradiance,
  } = ctx

  const metalness = clamp(floatOf(spec.metallic), 0.0, 1.0)
  const hasPerturbedNormal = Boolean(spec.normal || spec.height)
  const roughness = getThreeRoughness(
    clamp(floatOf(spec.roughness), 0.0, 1.0),
    !isThumb,
    geomNormalView,
    hasPerturbedNormal ? nView : undefined,
  )
  const diffuseContribution = diffuseColor.mul(metalness.oneMinus())

  let specularColor: Node<'vec3'> = vec3(0.04)
  let specularF90: Node<'float'> = float(1.0)
  let iorVal: Node<'float'> = float(1.5)

  const isPhys = spec.model === 'physical'
  if (isPhys) {
    iorVal = spec.ior ? max(floatOf(spec.ior), 1.0) : float(1.5)
    const specColorTint = spec.specularColor ? toLinearRgb(spec.specularColor) : vec3(1.0)
    const specIntensity = spec.specularIntensity ? max(floatOf(spec.specularIntensity), 0.0) : float(1.0)
    const f0Dielectric = pow2(iorVal.sub(1.0).div(iorVal.add(1.0)))
    specularColor = min(specColorTint.mul(f0Dielectric), vec3(1.0)).mul(specIntensity)
    specularF90 = mix(specIntensity, float(1.0), metalness)
  }
  const specularColorBlended = mix(specularColor, diffuseColor, metalness)

  const diffuseRoughnessNode =
    isPhys && spec.diffuseRoughness ? clamp(floatOf(spec.diffuseRoughness), 0.0, 1.0) : null
  const retroWeightNode =
    isPhys && spec.retroreflectivity ? clamp(floatOf(spec.retroreflectivity), 0.0, 1.0) : null

  let iridWeight: Node<'float'> | undefined
  let iridFresnel: Node<'vec3'> | undefined
  let iridF0Dielectric: Node<'vec3'> | undefined
  let iridF0Metallic: Node<'vec3'> | undefined
  if (isPhys && spec.iridescence) {
    iridWeight = clamp(floatOf(spec.iridescence), 0.0, 1.0)
    const iridIor = spec.iridescenceIOR ? max(floatOf(spec.iridescenceIOR), 1.0) : float(1.3)
    const iridThick = spec.iridescenceThickness ? max(floatOf(spec.iridescenceThickness), 0.0) : float(400.0)
    const fresnelDiel = evalThreeIridescence(float(1.0), iridIor, dotNV, iridThick, specularColor)
    const fresnelMetal = evalThreeIridescence(float(1.0), iridIor, dotNV, iridThick, diffuseColor)
    iridFresnel = mix(fresnelDiel, fresnelMetal, metalness)
    iridF0Dielectric = schlickToF0(fresnelDiel, float(1.0), dotNV)
    iridF0Metallic = schlickToF0(fresnelMetal, float(1.0), dotNV)
  }

  const anisoOrtho = isPhys && spec.anisotropy ? buildOrthoTangentFrameView(nView, sphereFrame) : null
  const anisotropyFrame =
    isPhys && spec.anisotropy && anisoOrtho
      ? buildAnisotropyFrame(
          clamp(floatOf(spec.anisotropy), 0.0, 1.0),
          spec.anisotropyRotation ? floatOf(spec.anisotropyRotation) : float(0.0),
          roughness,
          nView,
          anisoOrtho.t,
          anisoOrtho.b,
          vView,
        )
      : undefined

  let clearcoatWeight: Node<'float'> | null = null
  let clearcoatRoughness: Node<'float'> = float(0.045)
  let ccNormalView: Node<'vec3'> = nView
  if (isPhys && spec.clearcoat) {
    clearcoatWeight = clamp(floatOf(spec.clearcoat), 0.0, 1.0)
    if (spec.clearcoatNormal) {
      const ccScale = spec.clearcoatNormalScale ? floatOf(spec.clearcoatNormalScale) : float(1.0)
      ccNormalView = applyTangentNormal(spec.clearcoatNormal, ccScale, geomNormalView, sphereFrame)
    }
    const ccRoughRaw = spec.clearcoatRoughness ? clamp(floatOf(spec.clearcoatRoughness), 0.0, 1.0) : float(0.0)
    clearcoatRoughness = getThreeRoughness(
      ccRoughRaw,
      !isThumb,
      geomNormalView,
      spec.clearcoatNormal || hasPerturbedNormal ? ccNormalView : undefined,
    )
  }

  let sheenColorWeighted: Node<'vec3'> | null = null
  let sheenRoughness: Node<'float'> = float(0.5)
  if (isPhys && spec.sheen) {
    const sWeight = clamp(floatOf(spec.sheen), 0.0, 1.0)
    const sTint = spec.sheenColor ? toLinearRgb(spec.sheenColor) : vec3(1.0)
    sheenColorWeighted = sTint.mul(sWeight)
    sheenRoughness = spec.sheenRoughness ? clamp(floatOf(spec.sheenRoughness), 0.04, 1.0) : float(0.5)
  }

  const dfg = sampleDfgLut(roughness, dotNV)
  const ess = max(dfg.x.add(dfg.y), 1e-4)
  const multiScatteringCompensation = specularColorBlended.mul(ess.reciprocal().sub(1.0)).add(1.0)

  const dielScatter = computeMultiscattering(dfg, specularF90, specularColor, iridWeight, iridF0Dielectric)
  const metalScatter = computeMultiscattering(dfg, specularF90, diffuseColor, iridWeight, iridF0Metallic)
  const singleScattering = mix(dielScatter.singleScatter, metalScatter.singleScatter, metalness)
  const multiScattering = mix(dielScatter.multiScatter, metalScatter.multiScatter, metalness)

  const eonAlbedo = diffuseRoughnessNode ? eonDirectionalAlbedo(diffuseColor, diffuseRoughnessNode, dotNV) : null

  let directDiffuse: Node<'vec3'> = vec3(0.0)
  let directSpecular: Node<'vec3'> = vec3(0.0)
  let clearcoatSpecularDirect: Node<'vec3'> = vec3(0.0)
  let sheenSpecularDirect: Node<'vec3'> = vec3(0.0)

  for (const light of lights) {
    const dotNL = clamp(nView.dot(light.dir), 0.0, 1.0)
    let irradiance = light.color.mul(dotNL)

    if (sheenColorWeighted) {
      sheenSpecularDirect = sheenSpecularDirect.add(
        irradiance.mul(brdfSheen(light.dir, nView, vView, sheenColorWeighted, sheenRoughness)),
      )
      const sheenAlbV = iblSheenBrdf(nView, vView, sheenRoughness)
      const sheenAlbL = iblSheenBrdf(nView, light.dir, sheenRoughness)
      const maxSheen = max(max(sheenColorWeighted.x, sheenColorWeighted.y), sheenColorWeighted.z)
      irradiance = irradiance.mul(maxSheen.mul(max(sheenAlbV, sheenAlbL)).oneMinus())
    }

    if (clearcoatWeight) {
      const dotNLcc = clamp(ccNormalView.dot(light.dir), 0.0, 1.0)
      const ccIrradiance = light.color.mul(dotNLcc)
      clearcoatSpecularDirect = clearcoatSpecularDirect.add(
        ccIrradiance.mul(
          brdfGgx({
            lightDirection: light.dir,
            nView: ccNormalView,
            vView,
            f0: CLEARCOAT_F0,
            f90: CLEARCOAT_F90,
            roughness: clearcoatRoughness,
          }),
        ),
      )
    }

    const halfDir = light.dir.add(vView).normalize()
    const dotVH = clamp(vView.dot(halfDir), 0.0, 1.0)
    let F = fSchlickVec3(specularColor, specularF90, dotVH)
    let specularBRDF = brdfGgx({
      lightDirection: light.dir,
      nView,
      vView,
      f0: specularColorBlended,
      f90: specularF90,
      roughness,
      iridescenceWeight: iridWeight,
      iridescenceFresnel: iridFresnel,
      anisotropy: anisotropyFrame,
    })

    if (retroWeightNode) {
      const retroViewDir = reflect(vView.negate(), nView)
      const retroHalf = light.dir.add(retroViewDir).normalize()
      const dotRetroVH = clamp(retroViewDir.dot(retroHalf), 0.0, 1.0)
      const retroF = fSchlickVec3(specularColor, specularF90, dotRetroVH)
      const retroSpecBRDF = brdfGgx({
        lightDirection: light.dir,
        nView,
        vView: retroViewDir,
        f0: specularColorBlended,
        f90: specularF90,
        roughness,
        iridescenceWeight: iridWeight,
        iridescenceFresnel: iridFresnel,
        anisotropy: anisotropyFrame,
      })
      F = mix(F, retroF, retroWeightNode)
      specularBRDF = mix(specularBRDF, retroSpecBRDF, retroWeightNode)
    }

    const diffuseBRDF = diffuseRoughnessNode
      ? brdfEon(light.dir, diffuseColor, diffuseRoughnessNode, nView, vView).mul(metalness.oneMinus())
      : brdfLambert(diffuseContribution)

    directDiffuse = directDiffuse.add(irradiance.mul(diffuseBRDF).mul(F.oneMinus()))
    directSpecular = directSpecular.add(irradiance.mul(specularBRDF).mul(multiScatteringCompensation))
  }

  const radianceNormalView = anisotropyFrame ? anisotropyFrame.bentNormalView : nView
  const radiance = sampleThreeEnvironmentRadiance(
    sampleEnv,
    vView,
    radianceNormalView,
    roughness,
    envIntensity,
    toWorldDir,
    retroWeightNode ?? undefined,
  )

  const totalScatteringDielectric = dielScatter.singleScatter.add(dielScatter.multiScatter)
  const diffuseAlbedo = eonAlbedo ? eonAlbedo.mul(metalness.oneMinus()) : diffuseContribution
  const diffuseRemaining = diffuseAlbedo.mul(totalScatteringDielectric.oneMinus())
  const cosineWeightedIrradiance = iblIrradiance.mul(RECIPROCAL_PI)

  let indirectSpecular = radiance.mul(singleScattering).add(multiScattering.mul(cosineWeightedIrradiance))
  let indirectDiffuse = diffuseRemaining.mul(cosineWeightedIrradiance)
  let clearcoatSpecularIndirect: Node<'vec3'> = vec3(0.0)
  let sheenSpecularIndirect: Node<'vec3'> = vec3(0.0)

  if (sheenColorWeighted) {
    const sheenAlb = iblSheenBrdf(nView, vView, sheenRoughness)
    sheenSpecularIndirect = iblIrradiance.mul(sheenColorWeighted).mul(sheenAlb).mul(RECIPROCAL_PI)
    const maxSheen = max(max(sheenColorWeighted.x, sheenColorWeighted.y), sheenColorWeighted.z)
    const sheenEnergyComp = maxSheen.mul(sheenAlb).oneMinus()
    indirectSpecular = indirectSpecular.mul(sheenEnergyComp)
    indirectDiffuse = indirectDiffuse.mul(sheenEnergyComp)
  }

  if (clearcoatWeight) {
    const dotNVcc = clamp(ccNormalView.dot(vView), 0.0, 1.0)
    const ccRadiance = sampleThreeEnvironmentRadiance(
      sampleEnv,
      vView,
      ccNormalView,
      clearcoatRoughness,
      envIntensity,
      toWorldDir,
    )
    clearcoatSpecularIndirect = ccRadiance.mul(environmentBrdf(dotNVcc, CLEARCOAT_F0, CLEARCOAT_F90, clearcoatRoughness))
  }

  const aoNV = dotNV.add(ambientOcclusion)
  const aoExp = exp2(roughness.mul(-16.0).oneMinus().negate())
  const aoSpecular = clamp(ambientOcclusion.sub(pow(aoNV, aoExp).oneMinus()), 0.0, 1.0)

  indirectDiffuse = indirectDiffuse.mul(ambientOcclusion)
  indirectSpecular = indirectSpecular.mul(aoSpecular)
  clearcoatSpecularIndirect = clearcoatSpecularIndirect.mul(ambientOcclusion)
  sheenSpecularIndirect = sheenSpecularIndirect.mul(ambientOcclusion)

  let totalDiffuse = directDiffuse.add(indirectDiffuse)
  if (isPhys && spec.transmission) {
    const transmissionWeight = clamp(floatOf(spec.transmission), 0.0, 1.0)
    const thick = spec.thickness ? max(floatOf(spec.thickness), 0.0) : float(0.0)
    const attColor = spec.attenuationColor ? toLinearRgb(spec.attenuationColor) : vec3(1.0)
    const attDist = spec.attenuationDistance ? max(floatOf(spec.attenuationDistance), 0.0) : float(0.0)
    const disp = spec.dispersion ? max(floatOf(spec.dispersion), 0.0) : null
    const vWorld = toWorldDir(vView)
    const mdlMtx = isThumb ? null : modelWorldMatrix

    let attenuatedColor: Node<'vec3'>
    if (disp) {
      const halfSpread = iorVal.sub(1.0).mul(disp.mul(0.025))
      const iorR = max(iorVal.sub(halfSpread), 1.0001)
      const iorG = max(iorVal, 1.0001)
      const iorB = max(iorVal.add(halfSpread), 1.0001)

      const rayR = getVolumeTransmissionRay(nWorld, vWorld, thick, iorR, mdlMtx)
      const rayG = getVolumeTransmissionRay(nWorld, vWorld, thick, iorG, mdlMtx)
      const rayB = getVolumeTransmissionRay(nWorld, vWorld, thick, iorB, mdlMtx)

      const sampleR = sampleEnv(rayR.normalize(), applyIorToRoughness(roughness, iorR)).mul(envIntensity).x
      const sampleG = sampleEnv(rayG.normalize(), applyIorToRoughness(roughness, iorG)).mul(envIntensity).y
      const sampleB = sampleEnv(rayB.normalize(), applyIorToRoughness(roughness, iorB)).mul(envIntensity).z

      const attR = diffuseContribution.x.mul(volumeAttenuation(length(rayR), attColor, attDist).x)
      const attG = diffuseContribution.y.mul(volumeAttenuation(length(rayG), attColor, attDist).y)
      const attB = diffuseContribution.z.mul(volumeAttenuation(length(rayB), attColor, attDist).z)

      attenuatedColor = vec3(sampleR.mul(attR), sampleG.mul(attG), sampleB.mul(attB))
    } else {
      const ray = getVolumeTransmissionRay(nWorld, vWorld, thick, iorVal, mdlMtx)
      const transSample = sampleEnv(ray.normalize(), applyIorToRoughness(roughness, iorVal)).mul(envIntensity)
      const transmittance = diffuseContribution.mul(volumeAttenuation(length(ray), attColor, attDist))
      attenuatedColor = transmittance.mul(transSample)
    }

    const F = environmentBrdf(dotNV, specularColorBlended, specularF90, roughness, dfg)
    totalDiffuse = mix(totalDiffuse, F.oneMinus().mul(attenuatedColor), transmissionWeight)
  }

  let total = totalDiffuse.add(directSpecular.add(indirectSpecular))
  if (clearcoatWeight) {
    const dotNVcc = clamp(ccNormalView.dot(vView), 0.0, 1.0)
    const fcc = fSchlickFloat(float(0.04), float(1.0), dotNVcc)
    total = total
      .mul(clearcoatWeight.mul(fcc).oneMinus())
      .add(clearcoatSpecularDirect.add(clearcoatSpecularIndirect).mul(clearcoatWeight))
  }
  if (sheenColorWeighted) {
    total = total.add(sheenSpecularDirect).add(sheenSpecularIndirect)
  }
  return total.add(emissive)
}

/** 对单个独立材质节点执行与 Three.js `0.187.0` 原生材质一致的光照求值，返回线性空间 RGB（缩略图阶段返回编码后的 sRGB）。 */
export function evaluateMaterialShade(
  spec: MaterialShadeSpec<Node>,
  stage: EvalStage,
  envSampler?: EnvPmremSampler,
  sphereFrame?: AnalyticThumbSphere,
): Node {
  if (stage === 'compute' || stage === 'vertex') {
    return vec3(0, 0, 0)
  }

  const isThumb = stage === 'thumbnail-plane' || stage === 'thumbnail-sphere'
  const sampleEnv: EnvPmremSampler = envSampler ?? fallbackEnvRadiance
  const toViewDir = (w: Vector3): Node<'vec3'> =>
    sphereFrame ? vec3(w.x, w.y, w.z).normalize() : vec3(w.x, w.y, w.z).transformDirection(cameraViewMatrix).normalize()
  const toWorldDir = (vd: Node<'vec3'>): Node<'vec3'> =>
    sphereFrame ? vd.normalize() : vd.transformDirection(cameraWorldMatrix).normalize()

  if (spec.model === 'basic') {
    return shadeBasic(spec, isThumb, sampleEnv, toWorldDir, sphereFrame)
  }

  const geomNormalView: Node<'vec3'> = new VarNode(
    sphereFrame ? sphereFrame.normal : spec.flatShading ? normalFlat.normalize() : normalView.normalize(),
    null,
    true,
  ) as unknown as Node<'vec3'>
  const nView = resolveShadingNormalView(spec, geomNormalView, sphereFrame)
  const vView = sphereFrame ? sphereFrame.viewDir : positionViewDirection.normalize()
  const dotNV = clamp(nView.dot(vView), 0.0, 1.0)
  const nWorld = toWorldDir(nView)

  const ctx: LitShadeContext = {
    isThumb,
    sphereFrame,
    sampleEnv,
    toWorldDir,
    geomNormalView,
    nView,
    vView,
    dotNV,
    nWorld,
    diffuseColor: toLinearRgb(spec.baseColor),
    emissive: toLinearRgb(spec.emissive).mul(max(floatOf(spec.emissiveIntensity), 0.0)),
    ambientOcclusion: clamp(floatOf(spec.ao), 0.0, 1.0),
    envIntensity: spec.envMapIntensity ? max(floatOf(spec.envMapIntensity), 0.0) : float(1.0),
    lights: [
      { dir: toViewDir(STUDIO_LIGHTS[0].dir), color: vec3(STUDIO_LIGHTS[0].color.r, STUDIO_LIGHTS[0].color.g, STUDIO_LIGHTS[0].color.b) },
      { dir: toViewDir(STUDIO_LIGHTS[1].dir), color: vec3(STUDIO_LIGHTS[1].color.r, STUDIO_LIGHTS[1].color.g, STUDIO_LIGHTS[1].color.b) },
    ],
    iblIrradiance: sampleEnv(nWorld, float(1.0)).mul(PI).mul(spec.envMapIntensity ? max(floatOf(spec.envMapIntensity), 0.0) : float(1.0)),
  }

  let outgoingLight: Node<'vec3'>
  switch (spec.model) {
    case 'lambert':
      outgoingLight = shadeLambert(spec, ctx)
      break
    case 'phong':
      outgoingLight = shadePhong(spec, ctx)
      break
    case 'toon':
      outgoingLight = shadeToon(spec, ctx)
      break
    default:
      outgoingLight = shadePbr(spec, ctx)
      break
  }

  if (isThumb) {
    const compressed = sRGBTransferOETF(outgoingLight.div(outgoingLight.add(vec3(1.0)))) as Node<'vec3'>
    return new VarNode(compressed, null, true)
  }
  return new VarNode(outgoingLight, null, true)
}
