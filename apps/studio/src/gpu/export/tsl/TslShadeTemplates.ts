/**
 * 按需拼装与运行时 `ThreeBsdfPort.ts` / `MaterialLighting.ts` / `StudioLights.ts` 1:1 严格对齐的 TSL 辅助代码模板。
 * 统一同步光源真源、细粒度 `dpdxFine`/`dpdyFine` 偏导、Tokuyoshi/Kaplanyan 法线方差高光抗锯齿与 `positionViewDirection`。
 */

import { STUDIO_KEY_LIGHT, STUDIO_RIM_LIGHT } from '../../core/StudioLights'
import { formatFloat, type ShadeFeatureFlags } from './TslCodePrinter'

/** 生成 WGSL 细粒度单像素屏幕偏导辅助函数（与 `ThreeBsdfPort.ts` 对齐）。 */
export function buildFineDerivHelperLines(
  flags: Pick<ShadeFeatureFlags, 'hasFineDerivFloat' | 'hasFineDerivVec3'>,
  tslImports: Set<string>,
  webgpuImports: Set<string>,
): string[] {
  const out: string[] = []
  if (flags.hasFineDerivFloat) {
    tslImports.add('wgslFn')
    tslImports.add('float')
    webgpuImports.add('type Node')
    out.push(
      `const wgslDpdxFine = wgslFn('fn starry_dpdx_fine(v: f32) -> f32 { return dpdxFine(v); }')`,
      `const wgslDpdyFine = wgslFn('fn starry_dpdy_fine(v: f32) -> f32 { return dpdyFine(v); }')`,
      `const dpdxFineFloat = (v: Node) => wgslDpdxFine({ v: float(v) }) as unknown as Node<'float'>`,
      `const dpdyFineFloat = (v: Node) => wgslDpdyFine({ v: float(v) }) as unknown as Node<'float'>`,
    )
  }
  if (flags.hasFineDerivVec3) {
    tslImports.add('wgslFn')
    webgpuImports.add('type Node')
    out.push(
      `const wgslDpdxFineVec3 = wgslFn('fn starry_dpdx_fine3(v: vec3<f32>) -> vec3<f32> { return dpdxFine(v); }')`,
      `const wgslDpdyFineVec3 = wgslFn('fn starry_dpdy_fine3(v: vec3<f32>) -> vec3<f32> { return dpdyFine(v); }')`,
      `const dpdxFineVec3 = (v: Node<'vec3'>) => wgslDpdxFineVec3({ v }) as unknown as Node<'vec3'>`,
      `const dpdyFineVec3 = (v: Node<'vec3'>) => wgslDpdyFineVec3({ v }) as unknown as Node<'vec3'>`,
    )
  }
  return out
}

/** 生成与运行时 `MaterialLighting.perturbBumpView` 一致的 Mikkelsen 表面梯度凹凸扰动辅助函数。 */
export function buildBumpHelperLines(): string[] {
  return [
    `function perturbProceduralBump(heightNode: Node, bumpScaleNode: Node, baseNormal: Node<'vec3'>): Node<'vec3'> {`,
    `  const dHx = dpdxFineFloat(heightNode).mul(float(bumpScaleNode))`,
    `  const dHy = dpdyFineFloat(heightNode).mul(float(bumpScaleNode))`,
    `  const vSigmaX = dpdxFineVec3(positionView)`,
    `  const vSigmaY = dpdyFineVec3(positionView)`,
    `  const vN = baseNormal.normalize()`,
    `  const r1 = vSigmaY.cross(vN)`,
    `  const r2 = vN.cross(vSigmaX)`,
    `  const fDet = vSigmaX.dot(r1).mul(faceDirection)`,
    `  const vGrad = fDet.sign().mul(dHx.mul(r1).add(dHy.mul(r2)))`,
    `  return fDet.abs().max(1e-7).mul(vN).sub(vGrad).normalize()`,
    `}`,
  ]
}

/** 按图内实际启用的光学子模块生成可组合 `shadeStarryMaterial` 函数及最小依赖表。 */
export function buildExportedShadeHelperLines(
  flags: ShadeFeatureFlags,
  tslImports: Set<string>,
  webgpuImports: Set<string>,
): string[] {
  if (flags.hasHeightBump) {
    flags.hasFineDerivFloat = true
    flags.hasFineDerivVec3 = true
  }
  if (flags.hasPbr) {
    flags.hasFineDerivVec3 = true
  }

  webgpuImports.add('type Node')
  webgpuImports.add('type Texture')
  for (const sym of [
    'abs',
    'bitangentView',
    'BRDF_Lambert',
    'cameraViewMatrix',
    'cameraWorldMatrix',
    'clamp',
    'float',
    'length',
    'max',
    'mix',
    'normalFlat',
    'normalView',
    'pmremTexture',
    'positionViewDirection',
    'reflect',
    'select',
    'smoothstep',
    'sRGBTransferEOTF',
    'tangentView',
    'unpackRGBToNormal',
    'vec2',
    'vec3',
  ]) {
    tslImports.add(sym)
  }

  const keyDirStr = `${formatFloat(STUDIO_KEY_LIGHT.dir.x)}, ${formatFloat(STUDIO_KEY_LIGHT.dir.y)}, ${formatFloat(STUDIO_KEY_LIGHT.dir.z)}`
  const keyColStr = `${formatFloat(STUDIO_KEY_LIGHT.color.r)}, ${formatFloat(STUDIO_KEY_LIGHT.color.g)}, ${formatFloat(STUDIO_KEY_LIGHT.color.b)}`
  const rimDirStr = `${formatFloat(STUDIO_RIM_LIGHT.dir.x)}, ${formatFloat(STUDIO_RIM_LIGHT.dir.y)}, ${formatFloat(STUDIO_RIM_LIGHT.dir.z)}`
  const rimColStr = `${formatFloat(STUDIO_RIM_LIGHT.color.r)}, ${formatFloat(STUDIO_RIM_LIGHT.color.g)}, ${formatFloat(STUDIO_RIM_LIGHT.color.b)}`

  const out: string[] = [
    ...buildFineDerivHelperLines(flags, tslImports, webgpuImports),
    `const STARRY_PI = Math.PI`,
    `const STARRY_INV_PI = 1 / Math.PI`,
    `const STARRY_EPS = 1e-6`,
    ``,
    `function buildOrthoTangentFrameView(baseN: Node<'vec3'>): { t: Node<'vec3'>; b: Node<'vec3'> } {`,
    `  const selF = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>`,
    `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
    `  const rawT = tangentView as unknown as Node<'vec3'>`,
    `  const rawB = bitangentView as unknown as Node<'vec3'>`,
    `  const projT = rawT.sub(baseN.mul(baseN.dot(rawT)))`,
    `  const projLen = length(projT)`,
    `  const refUp = selV3(abs(baseN.y).lessThan(0.92), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0))`,
    `  const t = selV3(projLen.greaterThan(1e-4), projT.div(max(projLen, 1e-4)), refUp.cross(baseN).normalize())`,
    `  const sign = selF(baseN.cross(rawT).dot(rawB).lessThan(0.0), float(-1.0), float(1.0))`,
    `  const b = baseN.cross(t).mul(sign).normalize()`,
    `  return { t, b }`,
    `}`,
    `function applyOrthoTangentNormal(rawNormal: Node, scale: Node<'float'>, baseN: Node<'vec3'>): Node<'vec3'> {`,
    `  const mapN = unpackRGBToNormal(rawNormal as Node<'vec3'>)`,
    `  const { t, b } = buildOrthoTangentFrameView(baseN)`,
    `  return t.mul(mapN.x.mul(scale)).add(b.mul(mapN.y.mul(scale))).add(baseN.mul(mapN.z)).normalize()`,
    `}`,
  ]

  if (flags.hasPbr || flags.hasPhong || flags.hasClearcoat || flags.hasIridescence) {
    tslImports.add('F_Schlick')
    out.push(
      ``,
      `const fSchlickVec3 = (f0: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>) => F_Schlick({ f0, f90, dotVH }) as unknown as Node<'vec3'>`,
    )
  }
  if (flags.hasClearcoat || flags.hasIridescence) {
    tslImports.add('F_Schlick')
    out.push(
      `const fSchlickFloat = (f0: Node<'float'>, f90: Node<'float'>, dotVH: Node<'float'>) => F_Schlick({ f0, f90, dotVH }) as unknown as Node<'float'>`,
    )
  }

  if (flags.hasHeightBump) {
    for (const sym of ['faceDirection', 'positionView']) tslImports.add(sym)
    out.push(``, ...buildBumpHelperLines())
  }

  if (flags.hasEnvCombine) {
    out.push(
      ``,
      `function applyBasicEnvCombine(outgoing: Node<'vec3'>, envColor: Node<'vec3'>, weight: Node<'float'>, mode: 'multiply' | 'mix' | 'add' = 'multiply'): Node<'vec3'> {`,
      `  const w = clamp(weight, 0.0, 1.0)`,
      `  if (mode === 'add') return outgoing.add(envColor.mul(w))`,
      `  if (mode === 'mix') return mix(outgoing, envColor, w)`,
      `  return mix(outgoing, outgoing.mul(envColor), w)`,
      `}`,
    )
  }

  if (flags.hasPhong) {
    tslImports.add('pow')
    out.push(
      ``,
      `function brdfBlinnPhong(lDir: Node<'vec3'>, nV: Node<'vec3'>, vV: Node<'vec3'>, specColor: Node<'vec3'>, shininess: Node<'float'>): Node<'vec3'> {`,
      `  const h = lDir.add(vV).normalize()`,
      `  const dotNH = nV.dot(h).clamp()`,
      `  const dotVH = vV.dot(h).clamp()`,
      `  return fSchlickVec3(specColor, float(1.0), dotVH).mul(0.25).mul(shininess.mul(0.5).add(1.0).mul(STARRY_INV_PI).mul(pow(dotNH, shininess)))`,
      `}`,
    )
  }

  if (flags.hasToon) {
    tslImports.add('fwidth')
    tslImports.add('select')
    out.push(
      ``,
      `function getToonGradientIrradiance(nV: Node<'vec3'>, lDir: Node<'vec3'>, steps: Node<'float'>, shadowTint: Node<'vec3'>): Node<'vec3'> {`,
      `  const coord = nV.dot(lDir).mul(0.5).add(0.5)`,
      `  const fw = fwidth(coord).mul(0.5).clamp(0.001, 0.2)`,
      `  const twoStep = smoothstep(float(0.7).sub(fw), float(0.7).add(fw), coord)`,
      `  const nSteps = max(steps, 2.0)`,
      `  const scaled = coord.mul(nSteps)`,
      `  const idx = scaled.floor()`,
      `  const aa = fwidth(scaled).mul(0.5).clamp(0.002, 0.25)`,
      `  const multiStep = idx.add(smoothstep(float(0.5).sub(aa), float(0.5).add(aa), scaled.sub(idx))).div(max(nSteps.sub(1.0), 1.0)).clamp(0.0, 1.0)`,
      `  const t = (select as unknown as (c: Node, a: Node, b: Node) => Node<'float'>)(steps.lessThanEqual(2.01), twoStep, multiStep)`,
      `  return mix(shadowTint, vec3(1.0), t)`,
      `}`,
    )
  }

  if (flags.hasPbr) {
    for (const sym of [
      'abs',
      'D_GGX',
      'dFdx',
      'dFdy',
      'DFGLUT',
      'EnvironmentBRDF',
      'exp2',
      'min',
      'normalViewGeometry',
      'pow',
      'pow2',
      'pow4',
      'sqrt',
      'V_GGX_SmithCorrelated',
    ]) {
      tslImports.add(sym)
    }

    out.push(
      ``,
      `const sampleDfgLut = (roughness: Node<'float'>, dotNV: Node<'float'>) => DFGLUT({ roughness, dotNV }) as unknown as Node<'vec2'>`,
      `function environmentBrdf(dotNV: Node<'float'>, specColor: Node<'vec3'>, specF90: Node<'float'>, roughness: Node<'float'>, preDfg?: Node<'vec2'>): Node<'vec3'> {`,
      `  if (!preDfg) return EnvironmentBRDF({ dotNV, specularColor: specColor, specularF90: specF90, roughness }) as unknown as Node<'vec3'>`,
      `  return specColor.mul(preDfg.x).add(vec3(specF90).mul(preDfg.y))`,
      `}`,
      `function getThreeRoughness(roughnessInput: Node<'float'>, geomNormalView?: Node<'vec3'>, shadingNormalView?: Node<'vec3'>): Node<'float'> {`,
      `  const refN = geomNormalView ?? normalViewGeometry`,
      `  const dxy = max(abs(dFdx(refN)), abs(dFdy(refN)))`,
      `  const geoRough = max(max(dxy.x, dxy.y), dxy.z)`,
      `  let effective = min(roughnessInput.max(0.045).add(geoRough), 1.0)`,
      `  if (shadingNormalView) {`,
      `    const dnX = dpdxFineVec3(shadingNormalView)`,
      `    const dnY = dpdyFineVec3(shadingNormalView)`,
      `    const variance = min(dnX.dot(dnX).add(dnY.dot(dnY)).mul(0.25), 0.18)`,
      `    effective = clamp(sqrt(effective.mul(effective).add(variance)), 0.045, 1.0)`,
      `  }`,
      `  return effective`,
      `}`,
      `function computeMultiscattering(dfg: Node<'vec2'>, specF90: Node<'float'>, f0: Node<'vec3'>, iridW?: Node<'float'>, iridF0?: Node<'vec3'>) {`,
      `  const Fr = iridW && iridF0 ? mix(f0, iridF0, iridW) : f0`,
      `  const FssEss = Fr.mul(dfg.x).add(vec3(specF90).mul(dfg.y))`,
      `  const Ess = dfg.x.add(dfg.y)`,
      `  const Ems = Ess.oneMinus()`,
      `  const Favg = Fr.add(Fr.oneMinus().mul(0.047619))`,
      `  const Fms = FssEss.mul(Favg).div(max(Ems.mul(Favg).oneMinus(), STARRY_EPS))`,
      `  return { singleScatter: FssEss, multiScatter: Fms.mul(Ems) }`,
      `}`,
    )

    if (flags.hasAnisotropy) {
      for (const sym of [
        'bitangentView',
        'cos',
        'D_GGX_Anisotropic',
        'length',
        'select',
        'sin',
        'tangentView',
        'V_GGX_SmithCorrelated_Anisotropic',
      ]) {
        tslImports.add(sym)
      }
      out.push(
        `interface AnisotropyFrame { strength: Node<'float'>; alphaT: Node<'float'>; tView: Node<'vec3'>; bView: Node<'vec3'>; bentNormalView: Node<'vec3'> }`,
        `function buildAnisotropyFrame(anisoStrength: Node<'float'>, anisoRot: Node<'float'>, roughness: Node<'float'>, nView: Node<'vec3'>, vView: Node<'vec3'>): AnisotropyFrame {`,
        `  const selVec2 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec2'>`,
        `  const selVec3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const { t: tBase, b: bBase } = buildOrthoTangentFrameView(nView)`,
        `  const rawVec = vec2(cos(anisoRot), sin(anisoRot)).mul(anisoStrength)`,
        `  const len = length(rawVec)`,
        `  const dir = selVec2(len.equal(0.0), vec2(1.0, 0.0), rawVec.div(max(len, STARRY_EPS)))`,
        `  const strength = len.saturate()`,
        `  const alphaT = mix(pow2(roughness), float(1.0), pow2(strength))`,
        `  const tView = tBase.mul(dir.x).add(bBase.mul(dir.y)).normalize()`,
        `  const bView = bBase.mul(dir.x).sub(tBase.mul(dir.y)).normalize()`,
        `  const bentRaw = bView.cross(vView).cross(bView)`,
        `  const bentLen = length(bentRaw)`,
        `  let bent = selVec3(bentLen.greaterThan(STARRY_EPS), bentRaw.div(max(bentLen, STARRY_EPS)), nView)`,
        `  const weight = pow2(pow2(strength.mul(roughness.oneMinus()).oneMinus()))`,
        `  bent = mix(bent, nView, weight).normalize()`,
        `  return { strength, alphaT, tView, bView, bentNormalView: bent }`,
        `}`,
      )
    }

    out.push(
      `function brdfGgx(lDir: Node<'vec3'>, nView: Node<'vec3'>, vView: Node<'vec3'>, f0: Node<'vec3'>, f90: Node<'float'>, roughness: Node<'float'>, iridW?: Node<'float'>, iridF?: Node<'vec3'>${flags.hasAnisotropy ? ', aniso?: AnisotropyFrame' : ''}): Node<'vec3'> {`,
      `  const alpha = pow2(roughness.max(0.045))`,
      `  const h = lDir.add(vView).normalize()`,
      `  const dotNL = nView.dot(lDir).clamp()`,
      `  const dotNV = nView.dot(vView).clamp()`,
      `  const dotNH = nView.dot(h).clamp()`,
      `  const dotVH = vView.dot(h).clamp()`,
      `  let F = fSchlickVec3(f0, f90, dotVH)`,
      `  if (iridW && iridF) F = mix(F, iridF, iridW)`,
      ...(flags.hasAnisotropy
        ? [
            `  if (aniso) {`,
            `    const aT = max(aniso.alphaT, alpha)`,
            `    const dotTL = aniso.tView.dot(lDir), dotTV = aniso.tView.dot(vView), dotTH = aniso.tView.dot(h)`,
            `    const dotBL = aniso.bView.dot(lDir), dotBV = aniso.bView.dot(vView), dotBH = aniso.bView.dot(h)`,
            `    const V = V_GGX_SmithCorrelated_Anisotropic({ alphaT: aT, alphaB: alpha, dotTV, dotBV, dotTL, dotBL, dotNV, dotNL }) as unknown as Node<'float'>`,
            `    const D = D_GGX_Anisotropic({ alphaT: aT, alphaB: alpha, dotNH, dotTH, dotBH }) as unknown as Node<'float'>`,
            `    return F.mul(V).mul(D)`,
            `  }`,
          ]
        : []),
      `  const V = V_GGX_SmithCorrelated({ alpha, dotNL, dotNV }) as unknown as Node<'float'>`,
      `  const D = D_GGX({ alpha, dotNH }) as unknown as Node<'float'>`,
      `  return F.mul(V).mul(D)`,
      `}`,
    )

    if (flags.hasEon) {
      tslImports.add('BRDF_EON')
      tslImports.add('EON_DirectionalAlbedo')
    }

    if (flags.hasIridescence) {
      for (const sym of ['cos', 'exp', 'mat3', 'pow2', 'Schlick_to_F0', 'select', 'smoothstep', 'sqrt']) {
        tslImports.add(sym)
      }
      out.push(
        `const XYZ_TO_REC709 = mat3(3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252)`,
        `const schlickToF0 = (f: Node<'vec3'>, f90: Node<'float'>, dotVH: Node<'float'>) => (Schlick_to_F0 as unknown as (a: { f: Node; f90: Node; dotVH: Node }) => Node<'vec3'>)({ f, f90, dotVH })`,
        `function evalSensitivity(opd: Node<'float'>, shift: Node<'vec3'>): Node<'vec3'> {`,
        `  const phase = opd.mul(2.0 * STARRY_PI * 1.0e-9)`,
        `  const val = vec3(5.4856e-13, 4.4201e-13, 5.2481e-13), pos = vec3(1.681e6, 1.7953e6, 2.2084e6), variance = vec3(4.3278e9, 9.3046e9, 6.6121e9)`,
        `  const xLobe = float(${9.747e-14 * Math.sqrt(2.0 * Math.PI * 4.5282e9)}).mul(cos(phase.mul(2.2399e6).add(shift.x))).mul(exp(pow2(phase).mul(-4.5282e9)))`,
        `  let xyz = val.mul(sqrt(variance.mul(2.0 * STARRY_PI))).mul(cos(pos.mul(phase).add(shift))).mul(exp(pow2(phase).negate().mul(variance)))`,
        `  xyz = vec3(xyz.x.add(xLobe), xyz.y, xyz.z).div(1.0685e-7)`,
        `  return XYZ_TO_REC709.mul(xyz) as unknown as Node<'vec3'>`,
        `}`,
        `function evalThreeIridescence(outsideIOR: Node<'float'>, eta2: Node<'float'>, cosTheta1: Node<'float'>, thinFilmThickness: Node<'float'>, baseF0: Node<'vec3'>): Node<'vec3'> {`,
        `  const selF = select as unknown as (c: Node, t: Node, f: Node) => Node<'float'>`,
        `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const iridIOR = mix(outsideIOR, eta2, smoothstep(0.0, 0.03, thinFilmThickness))`,
        `  const sinTheta2Sq = pow2(outsideIOR.div(max(iridIOR, 1e-4))).mul(pow2(cosTheta1).oneMinus())`,
        `  const cosTheta2Sq = sinTheta2Sq.oneMinus(), cosTheta2 = sqrt(max(cosTheta2Sq, 0.0))`,
        `  const R0 = pow2(iridIOR.sub(outsideIOR).div(iridIOR.add(outsideIOR)))`,
        `  const R12 = fSchlickFloat(R0, float(1.0), cosTheta1), T121 = R12.oneMinus()`,
        `  const phi12 = selF(iridIOR.lessThan(outsideIOR), float(STARRY_PI), float(0.0)), phi21 = float(STARRY_PI).sub(phi12)`,
        `  const sqrtF0 = sqrt(clamp(baseF0, 0.0, 0.9999))`,
        `  const baseIOR = vec3(1.0).add(sqrtF0).div(max(vec3(1.0).sub(sqrtF0), vec3(1e-4)))`,
        `  const inc = vec3(iridIOR), R1 = pow2(baseIOR.sub(inc).div(baseIOR.add(inc)))`,
        `  const R23 = fSchlickVec3(R1, float(1.0), cosTheta2)`,
        `  const phi23 = vec3(selF(baseIOR.x.lessThan(iridIOR), float(STARRY_PI), float(0.0)), selF(baseIOR.y.lessThan(iridIOR), float(STARRY_PI), float(0.0)), selF(baseIOR.z.lessThan(iridIOR), float(STARRY_PI), float(0.0)))`,
        `  const opd = iridIOR.mul(thinFilmThickness).mul(cosTheta2).mul(2.0), phi = vec3(phi21).add(phi23)`,
        `  const R123 = clamp(R23.mul(R12), 1e-5, 0.9999), r123 = sqrt(R123), Rs = R23.mul(pow2(T121)).div(vec3(1.0).sub(R123))`,
        `  const C0 = Rs.add(R12), CmBase = Rs.sub(T121), Cm1 = CmBase.mul(r123), Cm2 = Cm1.mul(r123)`,
        `  const I = C0.add(Cm1.mul(evalSensitivity(opd, phi).mul(2.0))).add(Cm2.mul(evalSensitivity(opd.mul(2.0), phi.mul(2.0)).mul(2.0))).max(vec3(0.0))`,
        `  return selV3(cosTheta2Sq.lessThan(0.0), vec3(1.0), I)`,
        `}`,
      )
    }

    if (flags.hasSheen) {
      for (const sym of ['exp', 'pow', 'pow2']) tslImports.add(sym)
      out.push(
        `function brdfSheen(lDir: Node<'vec3'>, nV: Node<'vec3'>, vV: Node<'vec3'>, sColor: Node<'vec3'>, sRough: Node<'float'>): Node<'vec3'> {`,
        `  const h = lDir.add(vV).normalize(), dotNL = nV.dot(lDir).clamp(), dotNV = nV.dot(vV).clamp(), dotNH = nV.dot(h).clamp()`,
        `  const alpha = pow2(clamp(sRough, 0.04, 1.0)), invA = float(1.0).div(alpha)`,
        `  const D = float(2.0).add(invA).mul(pow(max(pow2(dotNH).oneMinus(), 0.0078125), invA.mul(0.5))).div(2.0 * STARRY_PI)`,
        `  const V = clamp(float(1.0).div(max(float(4.0).mul(dotNL.add(dotNV).sub(dotNL.mul(dotNV))), STARRY_EPS)), 0.0, 1.0)`,
        `  return sColor.mul(D.mul(V))`,
        `}`,
        `function iblSheenBrdf(nV: Node<'vec3'>, dirV: Node<'vec3'>, sRough: Node<'float'>): Node<'float'> {`,
        `  const dotNV = nV.dot(dirV).saturate(), r = clamp(sRough, 0.04, 1.0), r2 = r.mul(r), rInv = r.add(0.1).reciprocal()`,
        `  const a = float(-1.9362).add(r.mul(1.0678)).add(r2.mul(0.4573)).sub(rInv.mul(0.8469))`,
        `  const b = float(-0.6014).add(r.mul(0.5538)).sub(r2.mul(0.467)).sub(rInv.mul(0.1255))`,
        `  return exp(a.mul(dotNV).add(b)).saturate()`,
        `}`,
      )
    }

    if (flags.hasTransmission) {
      for (const sym of ['element', 'exp', 'length', 'log', 'modelWorldMatrix', 'refract', 'select', 'uint']) {
        tslImports.add(sym)
      }
      out.push(
        `function applyIorToRoughness(r: Node<'float'>, ior: Node<'float'>): Node<'float'> {`,
        `  return r.mul(clamp(ior.mul(2.0).sub(2.0), 0.0, 1.0))`,
        `}`,
        `function volumeAttenuation(dist: Node<'float'>, attColor: Node<'vec3'>, attDist: Node<'float'>): Node<'vec3'> {`,
        `  const selV3 = select as unknown as (c: Node, t: Node, f: Node) => Node<'vec3'>`,
        `  const coeff = log(max(attColor, vec3(1e-4))).negate().div(max(attDist, 1e-4))`,
        `  return selV3(attDist.greaterThan(0.0), exp(coeff.negate().mul(dist)), vec3(1.0))`,
        `}`,
        `function getVolumeTransmissionRay(nW: Node<'vec3'>, vW: Node<'vec3'>, thick: Node<'float'>, ior: Node<'float'>): Node<'vec3'> {`,
        `  const matCol = element as unknown as (m: Node, idx: Node) => Node<'vec4'>`,
        `  const refr = refract(vW.negate(), nW.normalize(), float(1.0).div(max(ior, 1.0001)))`,
        `  const scale = vec3(length(matCol(modelWorldMatrix, uint(0)).xyz), length(matCol(modelWorldMatrix, uint(1)).xyz), length(matCol(modelWorldMatrix, uint(2)).xyz))`,
        `  return refr.normalize().mul(thick.mul(scale))`,
        `}`,
      )
    }
  }

  out.push(
    ``,
    `interface StarryShadeSpec {`,
    `  model: 'basic' | 'lambert' | 'phong' | 'toon' | 'standard' | 'physical'`,
    `  baseColor: Node`,
    `  flatShading?: boolean`,
    `  normal?: Node`,
    `  normalScale?: Node`,
    `  height?: Node`,
    `  bumpScale?: Node`,
    `  emissive?: Node`,
    `  emissiveIntensity?: Node`,
    `  ao?: Node`,
    `  envMapIntensity?: Node`,
    `  envCombine?: 'multiply' | 'mix' | 'add'`,
    `  specular?: Node`,
    `  shininess?: Node`,
    `  specularStrength?: Node`,
    `  reflectivity?: Node`,
    `  shadowTint?: Node`,
    `  steps?: Node`,
    `  rimStrength?: Node`,
    `  metallic?: Node`,
    `  roughness?: Node`,
    `  diffuseRoughness?: Node`,
    `  clearcoat?: Node`,
    `  clearcoatRoughness?: Node`,
    `  clearcoatNormal?: Node`,
    `  clearcoatNormalScale?: Node`,
    `  transmission?: Node`,
    `  ior?: Node`,
    `  thickness?: Node`,
    `  attenuationColor?: Node`,
    `  attenuationDistance?: Node`,
    `  dispersion?: Node`,
    `  sheen?: Node`,
    `  sheenColor?: Node`,
    `  sheenRoughness?: Node`,
    `  iridescence?: Node`,
    `  iridescenceIOR?: Node`,
    `  iridescenceThickness?: Node`,
    `  anisotropy?: Node`,
    `  anisotropyRotation?: Node`,
    `  specularIntensity?: Node`,
    `  specularColor?: Node`,
    `  retroreflectivity?: Node`,
    `}`,
    ``,
    `/** 与 Three.js 0.187.0 原生光学管线 1:1 对齐的可组合材质节点着色求值器。 */`,
    `function shadeStarryMaterial(spec: StarryShadeSpec, envMap?: Texture, sceneEnvIntensity: Node<'float'> = float(1.0)): Node<'vec3'> {`,
    `  const toLinear = (n: Node) => sRGBTransferEOTF((n as Node<'vec3'>).max(0)) as Node<'vec3'>`,
    `  const toViewDir = (wx: number, wy: number, wz: number) => vec3(wx, wy, wz).transformDirection(cameraViewMatrix).normalize()`,
    `  const toWorldDir = (vd: Node<'vec3'>) => vd.transformDirection(cameraWorldMatrix).normalize()`,
    `  const envScale = max(sceneEnvIntensity, 0.0)`,
    `  const sampleEnv = (wd: Node<'vec3'>, r: Node<'float'>): Node<'vec3'> => {`,
    `    if (envMap) return (pmremTexture(envMap, wd, r) as unknown as Node<'vec3'>).mul(envScale)`,
    `    const d = wd.normalize()`,
    `    const sky = mix(vec3(0.08, 0.09, 0.1), vec3(0.55, 0.62, 0.72), d.y.mul(0.5).add(0.5))`,
    `    const keyBox = smoothstep(float(0.62), float(0.95), d.dot(vec3(${keyDirStr}))).mul(vec3(3.4, 3.3, 3.1))`,
    `    const rimBox = smoothstep(float(0.68), float(0.96), d.dot(vec3(${rimDirStr}))).mul(vec3(1.6, 1.9, 2.3))`,
    `    return mix(sky.add(keyBox).add(rimBox), sky.mul(1.25), clamp(r, 0.0, 1.0)).mul(envScale)`,
    `  }`,
    `  if (spec.model === 'basic') {`,
    `    const aoB = spec.ao ? clamp(float(spec.ao), 0.0, 1.0) : float(1.0)`,
    `    const baseOut = toLinear(spec.baseColor).mul(aoB)`,
    ...(flags.hasEnvCombine
      ? [
          `    if (!spec.reflectivity) return baseOut`,
          `    const nVB = normalView.normalize(), vVB = positionViewDirection.normalize()`,
          `    const bEnvInt = spec.envMapIntensity ? max(float(spec.envMapIntensity), 0.0) : float(1.0)`,
          `    const envC = sampleEnv(toWorldDir(reflect(vVB.negate(), nVB)), float(0.045)).mul(bEnvInt)`,
          `    return applyBasicEnvCombine(baseOut, envC, float(spec.reflectivity), spec.envCombine ?? 'multiply')`,
        ]
      : [`    return baseOut`]),
    `  }`,
    `  const geomNormalView: Node<'vec3'> = (spec.flatShading ? normalFlat.normalize() : normalView.normalize()).toVar()`,
    `  let nView: Node<'vec3'> = geomNormalView`,
    `  const nScale = spec.normalScale ? float(spec.normalScale) : float(1.0)`,
    `  if (spec.normal) nView = applyOrthoTangentNormal(spec.normal, nScale, geomNormalView)`,
    ...(flags.hasHeightBump
      ? [`  if (spec.height) nView = perturbProceduralBump(spec.height, spec.bumpScale ?? float(0.25), nView)`]
      : []),
    `  const vView = positionViewDirection.normalize()`,
    `  const dotNV = clamp(nView.dot(vView), 0.0, 1.0)`,
    `  const nWorld = toWorldDir(nView)`,
    `  const diffuseColor = toLinear(spec.baseColor)`,
    `  const emissive = spec.emissive ? toLinear(spec.emissive).mul(max(float(spec.emissiveIntensity ?? float(1.0)), 0.0)) : vec3(0.0)`,
    `  const ambientOcclusion = spec.ao ? clamp(float(spec.ao), 0.0, 1.0) : float(1.0)`,
    `  const envIntensity = spec.envMapIntensity ? max(float(spec.envMapIntensity), 0.0) : float(1.0)`,
    `  const lights = [`,
    `    { dir: toViewDir(${keyDirStr}), color: vec3(${keyColStr}) },`,
    `    { dir: toViewDir(${rimDirStr}), color: vec3(${rimColStr}) },`,
    `  ] as const`,
    `  const iblIrradiance = sampleEnv(nWorld, float(1.0)).mul(STARRY_PI).mul(envIntensity)`,
    `  if (spec.model === 'lambert') {`,
    `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
    `    let outL = lights[0].color.mul(clamp(nView.dot(lights[0].dir), 0.0, 1.0)).add(lights[1].color.mul(clamp(nView.dot(lights[1].dir), 0.0, 1.0))).mul(lambertTerm).add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion))`,
    ...(flags.hasEnvCombine
      ? [
          `    if (spec.reflectivity) {`,
          `      outL = applyBasicEnvCombine(outL, sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity), float(spec.reflectivity), spec.envCombine ?? 'multiply')`,
          `    }`,
        ]
      : []),
    `    return outL.add(emissive)`,
    `  }`,
  )

  if (flags.hasPhong) {
    out.push(
      `  if (spec.model === 'phong') {`,
      `    const specC = toLinear(spec.specular ?? vec3(1.0)), shin = max(float(spec.shininess ?? float(48.0)), 1e-4)`,
      `    const specStr = spec.specularStrength ? clamp(float(spec.specularStrength), 0.0, 1.0) : float(1.0)`,
      `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
      `    let dDiff: Node<'vec3'> = vec3(0.0), dSpec: Node<'vec3'> = vec3(0.0)`,
      `    for (const light of lights) {`,
      `      const irr = light.color.mul(clamp(nView.dot(light.dir), 0.0, 1.0))`,
      `      dDiff = dDiff.add(irr.mul(lambertTerm))`,
      `      dSpec = dSpec.add(irr.mul(brdfBlinnPhong(light.dir, nView, vView, specC, shin)).mul(specStr))`,
      `    }`,
      `    let outP = dDiff.add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)).add(dSpec)`,
      `    const envC = sampleEnv(toWorldDir(reflect(vView.negate(), nView)), float(0.045)).mul(envIntensity)`,
      `    outP = applyBasicEnvCombine(outP, envC, specStr.mul(float(spec.reflectivity ?? float(0.25))), spec.envCombine ?? 'mix')`,
      `    return outP.add(emissive)`,
      `  }`,
    )
  }

  if (flags.hasToon) {
    out.push(
      `  if (spec.model === 'toon') {`,
      `    const sTint = toLinear(spec.shadowTint ?? vec3(0.24, 0.27, 0.42)), steps = float(spec.steps ?? float(3.0)), rimS = max(float(spec.rimStrength ?? float(0.35)), 0.0)`,
      `    const lambertTerm = BRDF_Lambert({ diffuseColor }) as unknown as Node<'vec3'>`,
      `    let dDiff: Node<'vec3'> = vec3(0.0)`,
      `    for (const light of lights) dDiff = dDiff.add(getToonGradientIrradiance(nView, light.dir, steps, sTint).mul(light.color).mul(lambertTerm))`,
      `    const rimFill = smoothstep(float(0.62), float(0.92), dotNV.oneMinus()).mul(nView.dot(lights[1].dir).mul(0.5).add(0.5)).mul(rimS).mul(lights[1].color)`,
      `    return dDiff.add(iblIrradiance.mul(lambertTerm).mul(ambientOcclusion)).add(rimFill).add(emissive)`,
      `  }`,
    )
  }

  if (flags.hasPbr) {
    out.push(
      `  const samplePbrEnv = (radN: Node<'vec3'>, r: Node<'float'>, retroW?: Node<'float'>): Node<'vec3'> => {`,
      `    const rVec = mix(reflect(vView.negate(), radN), radN, pow4(r)).normalize()`,
      `    let rad = sampleEnv(toWorldDir(rVec), r).mul(envIntensity)`,
      ...(flags.hasRetro
        ? [
            `    if (retroW) {`,
            `      const retroVec = mix(vView, radN, pow4(r)).normalize()`,
            `      rad = mix(rad, sampleEnv(toWorldDir(retroVec), r).mul(envIntensity), clamp(retroW, 0.0, 1.0))`,
            `    }`,
          ]
        : []),
      `    return rad`,
      `  }`,
      `  const isPhys = spec.model === 'physical'`,
      `  const metalness = clamp(float(spec.metallic ?? float(0.0)), 0.0, 1.0)`,
      `  const hasPerturbedNormal = Boolean(spec.normal || spec.height)`,
      `  const roughness = getThreeRoughness(clamp(float(spec.roughness ?? float(0.4)), 0.0, 1.0), geomNormalView, hasPerturbedNormal ? nView : undefined)`,
      `  const diffuseContribution = diffuseColor.mul(metalness.oneMinus())`,
      `  let specularColor: Node<'vec3'> = vec3(0.04), specularF90: Node<'float'> = float(1.0), iorVal: Node<'float'> = float(1.5)`,
      `  if (isPhys) {`,
      `    iorVal = spec.ior ? max(float(spec.ior), 1.0) : float(1.5)`,
      `    const sTint = spec.specularColor ? toLinear(spec.specularColor) : vec3(1.0)`,
      `    const sInt = spec.specularIntensity ? max(float(spec.specularIntensity), 0.0) : float(1.0)`,
      `    specularColor = min(sTint.mul(pow2(iorVal.sub(1.0).div(iorVal.add(1.0)))), vec3(1.0)).mul(sInt)`,
      `    specularF90 = mix(sInt, float(1.0), metalness)`,
      `  }`,
      `  const specularColorBlended = mix(specularColor, diffuseColor, metalness)`,
      ...(flags.hasEon
        ? [`  const diffRoughNode = isPhys && spec.diffuseRoughness ? clamp(float(spec.diffuseRoughness), 0.0, 1.0) : null`]
        : []),
      ...(flags.hasRetro
        ? [`  const retroNode = isPhys && spec.retroreflectivity ? clamp(float(spec.retroreflectivity), 0.0, 1.0) : undefined`]
        : []),
      ...(flags.hasIridescence
        ? [
            `  let iridW: Node<'float'> | undefined, iridF: Node<'vec3'> | undefined, iridF0D: Node<'vec3'> | undefined, iridF0M: Node<'vec3'> | undefined`,
            `  if (isPhys && spec.iridescence) {`,
            `    iridW = clamp(float(spec.iridescence), 0.0, 1.0)`,
            `    const iIor = spec.iridescenceIOR ? max(float(spec.iridescenceIOR), 1.0) : float(1.3)`,
            `    const iThk = spec.iridescenceThickness ? max(float(spec.iridescenceThickness), 0.0) : float(400.0)`,
            `    const fD = evalThreeIridescence(float(1.0), iIor, dotNV, iThk, specularColor)`,
            `    const fM = evalThreeIridescence(float(1.0), iIor, dotNV, iThk, diffuseColor)`,
            `    iridF = mix(fD, fM, metalness)`,
            `    iridF0D = schlickToF0(fD, float(1.0), dotNV)`,
            `    iridF0M = schlickToF0(fM, float(1.0), dotNV)`,
            `  }`,
          ]
        : [
            `  const iridW: Node<'float'> | undefined = undefined, iridF: Node<'vec3'> | undefined = undefined, iridF0D: Node<'vec3'> | undefined = undefined, iridF0M: Node<'vec3'> | undefined = undefined`,
          ]),
      ...(flags.hasAnisotropy
        ? [
            `  const anisoFrame = isPhys && spec.anisotropy ? buildAnisotropyFrame(clamp(float(spec.anisotropy), 0.0, 1.0), spec.anisotropyRotation ? float(spec.anisotropyRotation) : float(0.0), roughness, nView, vView) : undefined`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `  let ccWeight: Node<'float'> | null = null, ccRough: Node<'float'> = float(0.045), ccNormal: Node<'vec3'> = nView`,
            `  if (isPhys && spec.clearcoat) {`,
            `    ccWeight = clamp(float(spec.clearcoat), 0.0, 1.0)`,
            `    if (spec.clearcoatNormal) {`,
            `      const cSc = spec.clearcoatNormalScale ? float(spec.clearcoatNormalScale) : float(1.0)`,
            `      ccNormal = applyOrthoTangentNormal(spec.clearcoatNormal, cSc, geomNormalView)`,
            `    }`,
            `    ccRough = getThreeRoughness(spec.clearcoatRoughness ? clamp(float(spec.clearcoatRoughness), 0.0, 1.0) : float(0.0), geomNormalView, spec.clearcoatNormal || hasPerturbedNormal ? ccNormal : undefined)`,
            `  }`,
          ]
        : []),
      ...(flags.hasSheen
        ? [
            `  let sheenWeighted: Node<'vec3'> | null = null, sheenRough: Node<'float'> = float(0.5)`,
            `  if (isPhys && spec.sheen) {`,
            `    sheenWeighted = (spec.sheenColor ? toLinear(spec.sheenColor) : vec3(1.0)).mul(clamp(float(spec.sheen), 0.0, 1.0))`,
            `    sheenRough = spec.sheenRoughness ? clamp(float(spec.sheenRoughness), 0.04, 1.0) : float(0.5)`,
            `  }`,
          ]
        : []),
      `  const dfg = sampleDfgLut(roughness, dotNV)`,
      `  const msComp = specularColorBlended.mul(max(dfg.x.add(dfg.y), 1e-4).reciprocal().sub(1.0)).add(1.0)`,
      `  const dielSc = computeMultiscattering(dfg, specularF90, specularColor, iridW, iridF0D)`,
      `  const metalSc = computeMultiscattering(dfg, specularF90, diffuseColor, iridW, iridF0M)`,
      `  const singleScatter = mix(dielSc.singleScatter, metalSc.singleScatter, metalness)`,
      `  const multiScatter = mix(dielSc.multiScatter, metalSc.multiScatter, metalness)`,
      `  let dDiff: Node<'vec3'> = vec3(0.0), dSpec: Node<'vec3'> = vec3(0.0)`,
      ...(flags.hasClearcoat ? [`  let ccDirect: Node<'vec3'> = vec3(0.0)`] : []),
      ...(flags.hasSheen ? [`  let shDirect: Node<'vec3'> = vec3(0.0)`] : []),
      `  for (const light of lights) {`,
      `    let irr = light.color.mul(clamp(nView.dot(light.dir), 0.0, 1.0))`,
      ...(flags.hasSheen
        ? [
            `    if (sheenWeighted) {`,
            `      shDirect = shDirect.add(irr.mul(brdfSheen(light.dir, nView, vView, sheenWeighted, sheenRough)))`,
            `      const maxS = max(max(sheenWeighted.x, sheenWeighted.y), sheenWeighted.z)`,
            `      irr = irr.mul(maxS.mul(max(iblSheenBrdf(nView, vView, sheenRough), iblSheenBrdf(nView, light.dir, sheenRough))).oneMinus())`,
            `    }`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `    if (ccWeight) {`,
            `      const ccIrr = light.color.mul(clamp(ccNormal.dot(light.dir), 0.0, 1.0))`,
            `      ccDirect = ccDirect.add(ccIrr.mul(brdfGgx(light.dir, ccNormal, vView, vec3(0.04), float(1.0), ccRough)))`,
            `    }`,
          ]
        : []),
      `    const halfDir = light.dir.add(vView).normalize()`,
      `    let F = fSchlickVec3(specularColor, specularF90, clamp(vView.dot(halfDir), 0.0, 1.0))`,
      `    let specBrdf = brdfGgx(light.dir, nView, vView, specularColorBlended, specularF90, roughness, iridW, iridF${flags.hasAnisotropy ? ', anisoFrame' : ''})`,
      ...(flags.hasRetro
        ? [
            `    if (retroNode) {`,
            `      const rV = reflect(vView.negate(), nView), rH = light.dir.add(rV).normalize()`,
            `      F = mix(F, fSchlickVec3(specularColor, specularF90, clamp(rV.dot(rH), 0.0, 1.0)), retroNode)`,
            `      specBrdf = mix(specBrdf, brdfGgx(light.dir, nView, rV, specularColorBlended, specularF90, roughness, iridW, iridF${flags.hasAnisotropy ? ', anisoFrame' : ''}), retroNode)`,
            `    }`,
          ]
        : []),
      ...(flags.hasEon
        ? [
            `    const diffBrdf = diffRoughNode ? BRDF_EON({ lightDirection: light.dir, diffuseColor, roughness: diffRoughNode, normalView: nView, viewDirection: vView }).mul(metalness.oneMinus()) : (BRDF_Lambert({ diffuseColor: diffuseContribution }) as unknown as Node<'vec3'>)`,
          ]
        : [`    const diffBrdf = BRDF_Lambert({ diffuseColor: diffuseContribution }) as unknown as Node<'vec3'>`]),
      `    dDiff = dDiff.add(irr.mul(diffBrdf).mul(F.oneMinus()))`,
      `    dSpec = dSpec.add(irr.mul(specBrdf).mul(msComp))`,
      `  }`,
      `  const radNormal = ${flags.hasAnisotropy ? 'anisoFrame ? anisoFrame.bentNormalView : nView' : 'nView'}`,
      `  const radiance = samplePbrEnv(radNormal, roughness${flags.hasRetro ? ', retroNode' : ''})`,
      `  const totalDiel = dielSc.singleScatter.add(dielSc.multiScatter)`,
      ...(flags.hasEon
        ? [
            `  const diffAlb = diffRoughNode ? EON_DirectionalAlbedo({ diffuseColor, roughness: diffRoughNode, dotNV }).mul(metalness.oneMinus()) : diffuseContribution`,
          ]
        : [`  const diffAlb = diffuseContribution`]),
      `  const cosIrr = iblIrradiance.mul(STARRY_INV_PI)`,
      `  let iSpec = radiance.mul(singleScatter).add(multiScatter.mul(cosIrr))`,
      `  let iDiff = diffAlb.mul(totalDiel.oneMinus()).mul(cosIrr)`,
      ...(flags.hasClearcoat ? [`  let ccIndirect: Node<'vec3'> = vec3(0.0)`] : []),
      ...(flags.hasSheen
        ? [
            `  let shIndirect: Node<'vec3'> = vec3(0.0)`,
            `  if (sheenWeighted) {`,
            `    const sAlb = iblSheenBrdf(nView, vView, sheenRough)`,
            `    shIndirect = iblIrradiance.mul(sheenWeighted).mul(sAlb).mul(STARRY_INV_PI)`,
            `    const sComp = max(max(sheenWeighted.x, sheenWeighted.y), sheenWeighted.z).mul(sAlb).oneMinus()`,
            `    iSpec = iSpec.mul(sComp)`,
            `    iDiff = iDiff.mul(sComp)`,
            `  }`,
          ]
        : []),
      ...(flags.hasClearcoat
        ? [
            `  if (ccWeight) {`,
            `    const dotNVcc = clamp(ccNormal.dot(vView), 0.0, 1.0)`,
            `    ccIndirect = samplePbrEnv(ccNormal, ccRough).mul(environmentBrdf(dotNVcc, vec3(0.04), float(1.0), ccRough))`,
            `  }`,
          ]
        : []),
      `  const aoExp = exp2(roughness.mul(-16.0).oneMinus().negate())`,
      `  const aoSpec = clamp(ambientOcclusion.sub(pow(dotNV.add(ambientOcclusion), aoExp).oneMinus()), 0.0, 1.0)`,
      `  iDiff = iDiff.mul(ambientOcclusion)`,
      `  iSpec = iSpec.mul(aoSpec)`,
      ...(flags.hasClearcoat ? [`  ccIndirect = ccIndirect.mul(ambientOcclusion)`] : []),
      ...(flags.hasSheen ? [`  shIndirect = shIndirect.mul(ambientOcclusion)`] : []),
      `  let totalDiff = dDiff.add(iDiff)`,
      ...(flags.hasTransmission
        ? [
            `  if (isPhys && spec.transmission) {`,
            `    const trW = clamp(float(spec.transmission), 0.0, 1.0)`,
            `    const thick = spec.thickness ? max(float(spec.thickness), 0.0) : float(0.0)`,
            `    const attC = spec.attenuationColor ? toLinear(spec.attenuationColor) : vec3(1.0)`,
            `    const attD = spec.attenuationDistance ? max(float(spec.attenuationDistance), 0.0) : float(0.0)`,
            `    const vW = toWorldDir(vView)`,
            ...(flags.hasDispersion
              ? [
                  `    let attCol: Node<'vec3'>`,
                  `    if (spec.dispersion) {`,
                  `      const spread = iorVal.sub(1.0).mul(max(float(spec.dispersion), 0.0).mul(0.025))`,
                  `      const iR = max(iorVal.sub(spread), 1.0001), iG = max(iorVal, 1.0001), iB = max(iorVal.add(spread), 1.0001)`,
                  `      const rR = getVolumeTransmissionRay(nWorld, vW, thick, iR), rG = getVolumeTransmissionRay(nWorld, vW, thick, iG), rB = getVolumeTransmissionRay(nWorld, vW, thick, iB)`,
                  `      const sR = sampleEnv(rR.normalize(), applyIorToRoughness(roughness, iR)).mul(envIntensity).x.mul(diffuseContribution.x).mul(volumeAttenuation(length(rR), attC, attD).x)`,
                  `      const sG = sampleEnv(rG.normalize(), applyIorToRoughness(roughness, iG)).mul(envIntensity).y.mul(diffuseContribution.y).mul(volumeAttenuation(length(rG), attC, attD).y)`,
                  `      const sB = sampleEnv(rB.normalize(), applyIorToRoughness(roughness, iB)).mul(envIntensity).z.mul(diffuseContribution.z).mul(volumeAttenuation(length(rB), attC, attD).z)`,
                  `      attCol = vec3(sR, sG, sB)`,
                  `    } else {`,
                  `      const ray = getVolumeTransmissionRay(nWorld, vW, thick, iorVal)`,
                  `      attCol = diffuseContribution.mul(volumeAttenuation(length(ray), attC, attD)).mul(sampleEnv(ray.normalize(), applyIorToRoughness(roughness, iorVal)).mul(envIntensity))`,
                  `    }`,
                ]
              : [
                  `    const ray = getVolumeTransmissionRay(nWorld, vW, thick, iorVal)`,
                  `    const attCol = diffuseContribution.mul(volumeAttenuation(length(ray), attC, attD)).mul(sampleEnv(ray.normalize(), applyIorToRoughness(roughness, iorVal)).mul(envIntensity))`,
                ]),
            `    const Fenv = environmentBrdf(dotNV, specularColorBlended, specularF90, roughness, dfg)`,
            `    totalDiff = mix(totalDiff, Fenv.oneMinus().mul(attCol), trW)`,
            `  }`,
          ]
        : []),
      `  let total = totalDiff.add(dSpec.add(iSpec))`,
      ...(flags.hasClearcoat
        ? [
            `  if (ccWeight) {`,
            `    const fcc = fSchlickFloat(float(0.04), float(1.0), clamp(ccNormal.dot(vView), 0.0, 1.0))`,
            `    total = total.mul(ccWeight.mul(fcc).oneMinus()).add(ccDirect.add(ccIndirect).mul(ccWeight))`,
            `  }`,
          ]
        : []),
      ...(flags.hasSheen ? [`  if (sheenWeighted) total = total.add(shDirect).add(shIndirect)`] : []),
      `  return total.add(emissive)`,
    )
  } else {
    out.push(`  return diffuseColor`)
  }

  out.push(`}`)
  return out
}
