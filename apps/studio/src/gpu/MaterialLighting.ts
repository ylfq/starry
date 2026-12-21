/**
 * 与 Three.js `0.187.0` 六种原生材质（Basic / Lambert / Phong / Toon / Standard / Physical）
 * 光学公式与管线 100% 一致的可组合纯 TSL 着色求值引擎。
 *
 * 复用 `ThreeBsdfPort.ts` 中从 `three/src/nodes/functions/*` 1:1 移植的 `DFGLUT`（16×16 RG16F 预积分表）、
 * `PhysicalLightingModel`、`PhongLightingModel`、`ToonLightingModel`、`BasicLightingModel` 与 `EnvironmentNode`，
 * 不依赖全局单例 `PropertyNode` 或原生 `MeshXXNodeMaterial` 实例，支持任意多材质节点自由混编并输出至多路 MRT。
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
import { Color, VarNode, Vector3, type Node } from 'three/webgpu'
import type { LitSurfaceCommon, MaterialShadeSpec } from '../graph'
import type { AnalyticThumbSphere } from './AnalyticThumbSphere'
import type { EvalStage } from './ExpressionBuilder'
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

// 与 GPUContext.pbrScene 中 DirectionalLightNode 完全一致的世界光向与线性辐射颜色（由 Three.Color 自动完成 sRGB -> Linear）
const KEY_DIR = new Vector3(-3.4, 4.4, 4.2).normalize()
const KEY_COLOR = new Color(0xfffaf2).multiplyScalar(2.1)
const RIM_DIR = new Vector3(3.8, 2.2, -3.6).normalize()
const RIM_COLOR = new Color(0xcbe2ff).multiplyScalar(0.85)

const CLEARCOAT_F0 = vec3(0.04)
const CLEARCOAT_F90 = float(1.0)

function toLinearRgb(node: Node): Node<'vec3'> {
  return sRGBTransferEOTF((node as Node<'vec3'>).max(0)) as Node<'vec3'>
}

/** Mikkelsen 表面梯度微凹凸法线扰动（支持任意 2D UV 或 3D 世界坐标程序化标量高度场）。 */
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

  const vSigmaX = dpdxFineVec3(surfPos).normalize()
  const vSigmaY = dpdyFineVec3(surfPos).normalize()
  const vN = baseNormal.normalize()

  const r1 = vSigmaY.cross(vN)
  const r2 = vN.cross(vSigmaX)
  const det = vSigmaX.dot(r1).mul(faceDirection)
  const vGrad = det.sign().mul(dHx.mul(r1).add(dHy.mul(r2)))
  return det.abs().max(1e-4).mul(vN).sub(vGrad).normalize()
}

/**
 * 针对当前观察空间法线 `baseN` 对网格切线基底执行 Gram-Schmidt 标准正交化：
 * 未发生顶点变形时退化为精确的原始 `(tangentView, bitangentView)`；
 * 当顶点偏移/置换同步更新了 `normalView`（或切线法线贴图扰动了 `nView`）时，保证切线帧与新法线严格正交不剪切。
 */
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
  const keyBox = smoothstep(float(0.62), float(0.95), d.dot(vec3(KEY_DIR.x, KEY_DIR.y, KEY_DIR.z))).mul(
    vec3(3.4, 3.3, 3.1),
  )
  const rimBox = smoothstep(float(0.68), float(0.96), d.dot(vec3(RIM_DIR.x, RIM_DIR.y, RIM_DIR.z))).mul(
    vec3(1.6, 1.9, 2.3),
  )
  const sharp = sky.add(keyBox).add(rimBox)
  return mix(sharp, sky.mul(1.25), clamp(roughness, 0, 1))
}

/**
 * 按 Three.js `EnvironmentNode.js` 的精确公式计算反射采样方向：
 * `reflectVec = pow4(roughness).mix(reflect(-V, N), N).normalize().transformDirection(cameraWorldMatrix)`
 * 防止高粗糙度表面采样到切平面背侧的漏光。
 */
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

  // ── 1. MeshBasicMaterial (`BasicLightingModel.js`) ──────────────────────────
  if (spec.model === 'basic') {
    const diffuseLinear = toLinearRgb(spec.baseColor)
    const ao = spec.ao ? clamp(floatOf(spec.ao), 0.0, 1.0) : float(1.0)
    let outgoing = diffuseLinear.mul(ao)

    if (spec.reflectivity) {
      const nV = sphereFrame ? sphereFrame.normal : normalView.normalize()
      const vV = sphereFrame
        ? sphereFrame.viewDir
        : isThumb
          ? positionViewDirection.normalize()
          : positionView.negate().normalize()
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

  // ── 受光材质公共上下文（对齐 NodeMaterial.setupDiffuseColor / setupLighting） ──
  const geomNormalView: Node<'vec3'> = new VarNode(
    sphereFrame
      ? sphereFrame.normal
      : spec.flatShading
        ? normalFlat.normalize()
        : normalView.normalize(),
    null,
    true,
  ) as unknown as Node<'vec3'>
  const nView = resolveShadingNormalView(spec, geomNormalView, sphereFrame)
  const vView = sphereFrame
    ? sphereFrame.viewDir
    : isThumb
      ? positionViewDirection.normalize()
      : positionView.negate().normalize()
  const dotNV = clamp(nView.dot(vView), 0.0, 1.0)
  const nWorld = toWorldDir(nView)

  const diffuseColor = toLinearRgb(spec.baseColor)
  const emissive = toLinearRgb(spec.emissive).mul(max(floatOf(spec.emissiveIntensity), 0.0))
  const ambientOcclusion = clamp(floatOf(spec.ao), 0.0, 1.0)
  const envIntensity = spec.envMapIntensity ? max(floatOf(spec.envMapIntensity), 0.0) : float(1.0)

  const lights = [
    { dir: toViewDir(KEY_DIR), color: vec3(KEY_COLOR.r, KEY_COLOR.g, KEY_COLOR.b) },
    { dir: toViewDir(RIM_DIR), color: vec3(RIM_COLOR.r, RIM_COLOR.g, RIM_COLOR.b) },
  ] as const

  // Three.js EnvironmentNode line 101: `irradiance = pmrem(normalWorld, 1.0) * PI * materialEnvIntensity`
  const iblIrradiance = sampleEnv(nWorld, float(1.0)).mul(PI).mul(envIntensity)

  let outgoingLight: Node<'vec3'>

  // ── 2. MeshLambertMaterial (`PhongLightingModel(false)` + `BasicLightingModel.finish`) ──
  if (spec.model === 'lambert') {
    let directDiffuse: Node<'vec3'> = vec3(0.0)
    const lambertTerm = brdfLambert(diffuseColor)
    for (const light of lights) {
      const dotNL = clamp(nView.dot(light.dir), 0.0, 1.0)
      const irradiance = light.color.mul(dotNL)
      directDiffuse = directDiffuse.add(irradiance.mul(lambertTerm))
    }
    const indirectDiffuse = iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)
    outgoingLight = directDiffuse.add(indirectDiffuse)

    if (spec.reflectivity) {
      const envColor = sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity)
      outgoingLight = applyBasicEnvCombine(
        outgoingLight,
        envColor,
        floatOf(spec.reflectivity),
        spec.envCombine ?? 'multiply',
      )
    }
    outgoingLight = outgoingLight.add(emissive)
  }

  // ── 3. MeshPhongMaterial (`PhongLightingModel(true)` + `BasicLightingModel.finish`) ──
  else if (spec.model === 'phong') {
    const specColor = toLinearRgb(spec.specular)
    const shininess = max(floatOf(spec.shininess), 1e-4)
    const specStrength = spec.specularStrength ? clamp(floatOf(spec.specularStrength), 0.0, 1.0) : float(1.0)
    const lambertTerm = brdfLambert(diffuseColor)

    let directDiffuse: Node<'vec3'> = vec3(0.0)
    let directSpecular: Node<'vec3'> = vec3(0.0)
    for (const light of lights) {
      const dotNL = clamp(nView.dot(light.dir), 0.0, 1.0)
      const irradiance = light.color.mul(dotNL)
      directDiffuse = directDiffuse.add(irradiance.mul(lambertTerm))
      directSpecular = directSpecular.add(
        irradiance.mul(brdfBlinnPhong(light.dir, nView, vView, specColor, shininess)).mul(specStrength),
      )
    }
    const indirectDiffuse = iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)
    outgoingLight = directDiffuse.add(indirectDiffuse).add(directSpecular)

    const envColor = sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity)
    outgoingLight = applyBasicEnvCombine(
      outgoingLight,
      envColor,
      specStrength.mul(floatOf(spec.reflectivity)),
      spec.envCombine ?? 'mix',
    )
    outgoingLight = outgoingLight.add(emissive)
  }

  // ── 4. MeshToonMaterial (`ToonLightingModel.js`) ──────────────────────────
  else if (spec.model === 'toon') {
    const shadowTint = toLinearRgb(spec.shadowTint)
    const steps = floatOf(spec.steps)
    const rimStrength = max(floatOf(spec.rimStrength), 0.0)
    const lambertTerm = brdfLambert(diffuseColor)

    let directDiffuse: Node<'vec3'> = vec3(0.0)
    for (const light of lights) {
      const gradIrradiance = getToonGradientIrradiance(nView, light.dir, steps, shadowTint).mul(light.color)
      directDiffuse = directDiffuse.add(gradIrradiance.mul(lambertTerm))
    }
    const indirectDiffuse = iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)
    const rimFill = smoothstep(float(0.62), float(0.92), dotNV.oneMinus())
      .mul(nView.dot(lights[1].dir).mul(0.5).add(0.5))
      .mul(rimStrength)
      .mul(lights[1].color)

    outgoingLight = directDiffuse.add(indirectDiffuse).add(rimFill).add(emissive)
  }

  // ── 5 & 6. MeshStandardMaterial & MeshPhysicalMaterial (`PhysicalLightingModel.js`) ──
  else {
    const metalness = clamp(floatOf(spec.metallic), 0.0, 1.0)
    const hasPerturbedNormal = Boolean(spec.normal || spec.height)
    const roughness = getThreeRoughness(
      clamp(floatOf(spec.roughness), 0.0, 1.0),
      !isThumb,
      geomNormalView,
      hasPerturbedNormal ? nView : undefined,
    )
    const diffuseContribution = diffuseColor.mul(metalness.oneMinus())

    // MeshStandardNodeMaterial.setupSpecular vs MeshPhysicalNodeMaterial.setupSpecular
    let specularColor: Node<'vec3'> = vec3(0.04)
    let specularF90: Node<'float'> = float(1.0)
    let iorVal: Node<'float'> = float(1.5)

    if (spec.model === 'physical') {
      iorVal = spec.ior ? max(floatOf(spec.ior), 1.0) : float(1.5)
      const specColorTint = spec.specularColor ? toLinearRgb(spec.specularColor) : vec3(1.0)
      const specIntensity = spec.specularIntensity ? max(floatOf(spec.specularIntensity), 0.0) : float(1.0)
      const f0Dielectric = pow2(iorVal.sub(1.0).div(iorVal.add(1.0)))
      specularColor = min(specColorTint.mul(f0Dielectric), vec3(1.0)).mul(specIntensity)
      specularF90 = mix(specIntensity, float(1.0), metalness)
    }
    const specularColorBlended = mix(specularColor, diffuseColor, metalness)

    // Physical 可选特性激活状态
    const isPhys = spec.model === 'physical'
    const diffuseRoughnessNode =
      isPhys && spec.diffuseRoughness ? clamp(floatOf(spec.diffuseRoughness), 0.0, 1.0) : null
    const retroWeightNode =
      isPhys && spec.retroreflectivity ? clamp(floatOf(spec.retroreflectivity), 0.0, 1.0) : null

    // Iridescence (PhysicalLightingModel.start lines 530-555)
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

    // Anisotropy (MeshPhysicalNodeMaterial.setupVariants lines 491-514 + AccessorsUtils.bentNormalView)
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

    // Clearcoat (PhysicalLightingModel lines 443-451)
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

    // Sheen (MeshPhysicalNodeMaterial lines 455-463: `sheen = sheenColor * sheenWeight`)
    let sheenColorWeighted: Node<'vec3'> | null = null
    let sheenRoughness: Node<'float'> = float(0.5)
    if (isPhys && spec.sheen) {
      const sWeight = clamp(floatOf(spec.sheen), 0.0, 1.0)
      const sTint = spec.sheenColor ? toLinearRgb(spec.sheenColor) : vec3(1.0)
      sheenColorWeighted = sTint.mul(sWeight)
      sheenRoughness = spec.sheenRoughness ? clamp(floatOf(spec.sheenRoughness), 0.04, 1.0) : float(0.5)
    }

    // 预积分 DFG_LUT + Turquin 直接光多重散射补偿 + Fdez-Agüera 间接光多重散射 (PhysicalLightingModel.start lines 591-613)
    const dfg = sampleDfgLut(roughness, dotNV)
    const ess = max(dfg.x.add(dfg.y), 1e-4)
    const multiScatteringCompensation = specularColorBlended.mul(ess.reciprocal().sub(1.0)).add(1.0)

    const dielScatter = computeMultiscattering(dfg, specularF90, specularColor, iridWeight, iridF0Dielectric)
    const metalScatter = computeMultiscattering(dfg, specularF90, diffuseColor, iridWeight, iridF0Metallic)
    const singleScattering = mix(dielScatter.singleScatter, metalScatter.singleScatter, metalness)
    const multiScattering = mix(dielScatter.multiScatter, metalScatter.multiScatter, metalness)

    const eonAlbedo = diffuseRoughnessNode
      ? eonDirectionalAlbedo(diffuseColor, diffuseRoughnessNode, dotNV)
      : null

    // ── 直接光积分 (PhysicalLightingModel.direct lines 648-705) ──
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
        const sheenEnergyComp = maxSheen.mul(max(sheenAlbV, sheenAlbL)).oneMinus()
        irradiance = irradiance.mul(sheenEnergyComp)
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

    // ── 间接光 IBL 积分 (EnvironmentNode.js + PhysicalLightingModel.indirectSpecular lines 821-897) ──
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
      const ccEnvBrdf = environmentBrdf(dotNVcc, CLEARCOAT_F0, CLEARCOAT_F90, clearcoatRoughness)
      clearcoatSpecularIndirect = ccRadiance.mul(ccEnvBrdf)
    }

    // ── 镜面高光 AO 遮蔽 (PhysicalLightingModel.ambientOcclusion lines 904-930) ──
    const aoNV = dotNV.add(ambientOcclusion)
    const aoExp = exp2(roughness.mul(-16.0).oneMinus().negate())
    const aoSpecular = clamp(ambientOcclusion.sub(pow(aoNV, aoExp).oneMinus()), 0.0, 1.0)

    indirectDiffuse = indirectDiffuse.mul(ambientOcclusion)
    indirectSpecular = indirectSpecular.mul(aoSpecular)
    clearcoatSpecularIndirect = clearcoatSpecularIndirect.mul(ambientOcclusion)
    sheenSpecularIndirect = sheenSpecularIndirect.mul(ambientOcclusion)

    // ── 体积透射折射、Beer-Lambert 吸收与三波长色散 (PhysicalLightingModel.getIBLVolumeRefraction + LightsNode lines 401-413) ──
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
      const backdrop = F.oneMinus().mul(attenuatedColor)
      totalDiffuse = mix(totalDiffuse, backdrop, transmissionWeight)
    }

    const totalSpecular = directSpecular.add(indirectSpecular)
    let total = totalDiffuse.add(totalSpecular)

    // ── PhysicalLightingModel.finish (Clearcoat 能量衰减 + Sheen 叠加) ──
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

    outgoingLight = total.add(emissive)
  }

  if (isThumb) {
    const compressed = sRGBTransferOETF(outgoingLight.div(outgoingLight.add(vec3(1.0)))) as Node<'vec3'>
    return new VarNode(compressed, null, true)
  }

  return new VarNode(outgoingLight, null, true)
}
