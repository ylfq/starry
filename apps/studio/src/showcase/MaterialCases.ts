/**
 * 完整三维多材质混编与多渲染目标（MRT）预设案例集。
 * 每个案例均由单一职责的独立材质节点（`standardMaterial` / `physicalMaterial` / `toonMaterial` / `phongMaterial`）
 * 计算并输出颜色信息，可经 `mix` 节点自由混合后连入专用 `mrtOutput` 材质渲染输出节点（同时驱动 Target 0..3 四路 MRT）。
 */

import type { Graph } from '../graph'
import { GraphBuilder } from './GraphBuilder'

/**
 * PBR-001 熔脉黑曜玄武岩（双材质混合 + 四路 MRT + 三维顶点置换）：
 * `standardMaterial`（粗糙玄武岩壳）与 `phongMaterial`（黑曜熔晶脉络 + 呼吸自发光）按裂隙遮罩实时 `mix` 后接入 `mrtOutput`。
 */
export function moltenObsidianGraph(): Graph {
  const g = new GraphBuilder()

  const pos = g.node('position', -1, 0)
  const worldPos = g.node('localToWorld', 0, 0)
  const scalePos = g.node('product', 1, 0, { params: { b: 2.35 } })
  const warpNoise = g.node('simplexNoise', 2, -0.9, { signature: 'color', params: { seed: 19 } })
  const warpedPos = g.node('add', 3, 0)
  const cells = g.node('voronoiNoise', 4, 0, { signature: 'color', params: { jitter: 0.92, seed: 5 } })

  const edgeGap = g.node('subtract', 5, 0.25)
  const crackMask = g.node('wgsl.smoothstep', 6, 0.95, { params: { a: 0.16, b: 0.018 } })
  const rockNormal = g.node('heightToNormal', 6, 0.0, { params: { strength: 1.55 } })

  const clock = g.node('time', 4, 2.0, { params: { speed: 1.8 } })
  const pulse = g.node('sin', 5, 2.0)
  const pulseBias = g.node('mapRange', 6, 2.0, {
    params: { fromMin: -1, fromMax: 1, toMin: 0.45, toMax: 1.0 },
  })
  const hotGlow = g.node('product', 7, 1.55)

  const rockAlbedo = g.node('ramp', 6, -1.0, {
    params: { shadow: '#13171b', mid: '#262d34', highlight: '#4c5661', contrast: 1.25 },
  })
  const roughRange = g.node('mapRange', 6, -1.9, {
    params: { fromMin: 0, fromMax: 0.35, toMin: 0.35, toMax: 0.86 },
  })
  const magmaColor = g.node('ramp', 8, 1.55, {
    params: { shadow: '#1a0502', mid: '#d12c0f', highlight: '#ffc154', contrast: 1.35 },
  })

  // 材质 A：粗糙风化玄武岩壳（Standard PBR 材质节点）
  const basaltMat = g.node('standardMaterial', 8, -0.7, {
    params: {
      metallic: 0.08,
      bumpScale: 0.36,
    },
  })

  // 材质 B：玻璃态黑曜熔脉（Phong 高光材质节点 + 脉动 HDR 熔岩发光）
  const magmaVeinMat = g.node('phongMaterial', 9, 0.8, {
    params: {
      baseColor: '#120a09',
      specular: '#ffd3a8',
      shininess: 140,
      reflectivity: 0.65,
      emissiveIntensity: 3.6,
    },
  })

  // 将两种不同着色模型的材质颜色按裂隙遮罩无缝混合
  const blendedColor = g.node('mix', 10, 0.0)

  const mrtOut = g.node('mrtOutput', 11, 0.1, {
    params: {
      toneMapped: true,
      mrt1Space: 'linear',
      mrt2Space: 'linear',
      mrt3Space: 'linear',
      displacementScale: 0.12,
      displacementMidlevel: 0.35,
    },
  })

  g.link(pos, worldPos, 'coord')
  g.link(worldPos, scalePos, 'a')
  g.link(scalePos, warpNoise, 'coord')
  g.link(scalePos, warpedPos, 'a')
  g.link(warpNoise, warpedPos, 'b')
  g.link(warpedPos, cells, 'coord')

  g.link(cells, edgeGap, 'a', 'f2')
  g.link(cells, edgeGap, 'b', 'f1')

  g.link(cells, rockAlbedo, 'factor', 'f1')
  g.link(edgeGap, roughRange, 'value')
  g.link(edgeGap, rockNormal, 'height')
  g.link(edgeGap, crackMask, 'c')

  g.link(clock, pulse, 'a')
  g.link(pulse, pulseBias, 'value')
  g.link(crackMask, hotGlow, 'a')
  g.link(pulseBias, hotGlow, 'b')
  g.link(hotGlow, magmaColor, 'factor')

  g.link(rockAlbedo, basaltMat, 'baseColor')
  g.link(roughRange, basaltMat, 'roughness')
  g.link(rockNormal, basaltMat, 'normal')

  g.link(rockNormal, magmaVeinMat, 'normal')
  g.link(magmaColor, magmaVeinMat, 'emissive')

  g.link(basaltMat, blendedColor, 'a')
  g.link(magmaVeinMat, blendedColor, 'b')
  g.link(crackMask, blendedColor, 'factor')

  g.link(blendedColor, mrtOut, 'color')
  g.link(rockNormal, mrtOut, 'mrt1')
  g.link(magmaColor, mrtOut, 'mrt2')
  g.link(roughRange, mrtOut, 'mrt3')
  g.link(cells, mrtOut, 'displacement', 'f1')

  return g.build()
}

/**
 * PBR-002 锻造大马士革钢（Physical 各向异性亮钢 + Standard 酸洗暗铁双材质混编 → 常规单目标 `materialOutput`）：
 * 将各向异性抛光高碳钢层与酸洗哑光暗铁层拆分为两个独立材质节点，按折叠锻纹遮罩混合后送入常规 `materialOutput`（无 MRT 附件约束）。
 */
export function damascusSteelGraph(): Graph {
  const g = new GraphBuilder()

  const uv = g.node('uv', 0, 0)
  const mtx = g.node('transformMatrix', 0, 1.1, { params: { scale: [3.6, 8.5], angle: 18 } })
  const tr = g.node('transform', 1, 0.3)

  const baseFlow = g.node('simplexNoise', 2, 0.3, { params: { seed: 14 } })
  const fineGrain = g.node('perlinNoise', 2, 1.5, { params: { seed: 42 } })
  const waveInput = g.node('wgsl.fma', 3, 0.3, { params: { b: 18.0 } })
  const bands = g.node('sin', 4, 0.3)
  const etched = g.node('wgsl.smoothstep', 5, 0.3, { params: { a: -0.25, b: 0.35 } })

  const etchNormal = g.node('heightToNormal', 6, 0.3, { params: { strength: 1.3 } })

  // 材质 A：酸洗蚀刻暗铁层（Standard PBR 材质）
  const etchedIronMat = g.node('standardMaterial', 7, -0.6, {
    params: {
      baseColor: '#3a414a',
      metallic: 0.72,
      roughness: 0.48,
    },
  })

  // 材质 B：抛光各向异性亮钢层（Physical 材质）
  const polishedSteelMat = g.node('physicalMaterial', 7, 0.9, {
    params: {
      baseColor: '#dfe7ee',
      metallic: 0.98,
      roughness: 0.13,
      enableAnisotropy: true,
      anisotropy: 0.72,
    },
  })

  const mixedBlade = g.node('mix', 8, 0.15)
  const matOut = g.node('materialOutput', 9, 0.15)

  g.link(uv, tr, 'coord', 'uv0')
  g.link(mtx, tr, 'matrix')
  g.link(tr, baseFlow, 'coord')
  g.link(tr, fineGrain, 'coord')
  g.link(baseFlow, waveInput, 'a')
  g.link(fineGrain, waveInput, 'c')
  g.link(waveInput, bands, 'a')
  g.link(bands, etched, 'c')

  g.link(etched, etchNormal, 'height')

  g.link(etchNormal, etchedIronMat, 'normal')
  g.link(etchNormal, polishedSteelMat, 'normal')

  g.link(etchedIronMat, mixedBlade, 'a')
  g.link(polishedSteelMat, mixedBlade, 'b')
  g.link(etched, mixedBlade, 'factor')

  g.link(mixedBlade, matOut, 'color')

  return g.build()
}

/**
 * PBR-003 冰翠羊脂清漆玉（Physical 透射体积吸收 + 极低粗糙清漆釉面 → 常规单目标 `materialOutput`）：
 * 基于精调存档移除未连接冗余节点，局部 3D 单纯形云絮同时调制玉色、透射率与微凹凸，配合球面菲涅尔温润边缘光。
 */
export function celadonJadeGraph(): Graph {
  const g = new GraphBuilder()

  const pos = g.node('position', 1, 0.5, {
    x: 285,
    y: 106,
  })
  const clouds = g.node('simplexNoise', 2, 0, {
    x: 620,
    y: 0,
    signature: 'color',
    params: { seed: 33 },
  })
  const fresnel = g.node('fresnel', 2, 1.35, {
    x: 620,
    y: 297,
    previewShape: 'sphere',
    params: { power: 5.36, bias: 0.13 },
  })

  const jadeTint = g.node('ramp', 4, -0.5, {
    x: 1240,
    y: -110,
    params: { shadow: '#2d7a64', mid: '#70c4a8', highlight: '#dcfaee', contrast: 1.15 },
  })
  const transRange = g.node('mapRange', 4, 0.5, {
    x: 1240,
    y: 110,
    params: { clamp: true, fromMin: 0, fromMax: 1, toMin: 0.88, toMax: 0.52 },
  })
  const rimGlow = g.node('ramp', 4, 1.5, {
    x: 1240,
    y: 330,
    params: { shadow: '#000000', mid: '#0d362a', highlight: '#4ca68a', contrast: 1.1 },
  })

  const jadePhysical = g.node('physicalMaterial', 6, 0.15, {
    x: 1882,
    y: 34,
    params: {
      enableClearcoat: true,
      enableTransmission: true,
      metallic: 0.08,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      ior: 1.58,
      thickness: 1.35,
      attenuationColor: '#3eb890',
      attenuationDistance: 1.1,
      bumpScale: 0.06,
      emissiveIntensity: 0.45,
    },
  })

  const matOut = g.node('materialOutput', 8, 0.1, { x: 2480, y: 22 })

  g.link(pos, clouds, 'coord')
  g.link(clouds, jadeTint, 'factor')
  g.link(clouds, transRange, 'value')
  g.link(fresnel, rimGlow, 'factor')

  g.link(jadeTint, jadePhysical, 'baseColor')
  g.link(transRange, jadePhysical, 'transmission')
  g.link(clouds, jadePhysical, 'height')
  g.link(rimGlow, jadePhysical, 'emissive')

  g.link(jadePhysical, matOut, 'color')

  return g.build()
}

/**
 * PBR-004 虹彩碳纤维编织（双着色流 MRT 同屏输出：Target 0 写实物理虹彩清漆 + MRT 1 卡通赛璐璐涂装 + MRT 2 法线 + MRT 3 粗糙度）：
 * 同一碳纤纹理同时驱动 `physicalMaterial`（主渲染 Target 0）与 `toonMaterial`（附加渲染目标 MRT 1），切换至 MRT 2×2 四宫格可同屏对比写实与风格化渲染！
 */
export function iridescentCarbonGraph(): Graph {
  const g = new GraphBuilder()

  const uv = g.node('uv', 0, 0)
  const tileMtx = g.node('transformMatrix', 0, 1.1, { params: { scale: [4.5, 4.5] } })
  const tiledUv = g.node('transform', 1, 0.3)

  const weaveTex = g.node('imageTexture', 2, 0.3, {
    params: { asset: 'builtin:weave', colorSpace: 'linear', wrap: 'repeat' },
  })
  const splitRgb = g.node('split', 3, 0.3, { signature: 'color' })

  const carbonAlbedo = g.node('ramp', 4, -0.8, {
    params: { shadow: '#0d1012', mid: '#1f252b', highlight: '#45515c', contrast: 1.25 },
  })
  const weaveNormal = g.node('heightToNormal', 4, 0.35, { params: { strength: 1.65 } })
  const weaveRough = g.node('mapRange', 4, 1.4, {
    params: { fromMin: 0, fromMax: 1, toMin: 0.48, toMax: 0.16 },
  })

  // Target 0 主渲染：薄膜干涉清漆碳纤维物理材质
  const carbonPhysical = g.node('physicalMaterial', 6, -0.4, {
    params: {
      enableClearcoat: true,
      enableIridescence: true,
      enableAnisotropy: true,
      metallic: 0.55,
      clearcoat: 0.92,
      clearcoatRoughness: 0.06,
      iridescence: 0.82,
      iridescenceIOR: 1.38,
      iridescenceThickness: 430,
      anisotropy: 0.65,
      normalScale: 1.15,
    },
  })

  // MRT 1 同步输出：卡通离散色阶涂装材质 AOV
  const carbonToon = g.node('toonMaterial', 6, 1.25, {
    params: {
      baseColor: '#5b7cfa',
      shadowTint: '#1f2442',
      steps: 3,
      rimStrength: 0.65,
      normalScale: 1.1,
    },
  })

  const mrtOut = g.node('mrtOutput', 8, 0.2, {
    params: {
      mrt1Space: 'srgb',
      mrt2Space: 'linear',
      mrt3Space: 'linear',
    },
  })

  g.link(uv, tiledUv, 'coord', 'uv0')
  g.link(tileMtx, tiledUv, 'matrix')
  g.link(tiledUv, weaveTex, 'coord')
  g.link(weaveTex, splitRgb, 'a', 'color')

  g.link(splitRgb, carbonAlbedo, 'factor', 'x')
  g.link(splitRgb, weaveNormal, 'height', 'x')
  g.link(splitRgb, weaveRough, 'value', 'x')

  g.link(carbonAlbedo, carbonPhysical, 'baseColor')
  g.link(weaveNormal, carbonPhysical, 'normal')
  g.link(weaveRough, carbonPhysical, 'roughness')

  g.link(weaveNormal, carbonToon, 'normal')

  g.link(carbonPhysical, mrtOut, 'color')
  g.link(carbonToon, mrtOut, 'mrt1')
  g.link(weaveNormal, mrtOut, 'mrt2')
  g.link(weaveRough, mrtOut, 'mrt3')

  return g.build()
}

/**
 * PBR-005 蓝宝冰翠晶化消融（皇家刚玉蓝宝石 Physical + 冰翠羊脂清漆玉 Physical + 三维噪声时间消融相变）：
 * - 上泳道：冰翠羊脂清漆玉（温润半透射 `IOR=1.58` + 翠色体积吸收 + 清漆釉面）；
 * - 下泳道：晶莹剔透皇家蓝宝石（刚玉折射率 `IOR=1.77`、`transmission=0.96`、三波长色散火彩 `dispersion=2.2`、深海皇家蓝 Beer-Lambert 吸收与微切面闪耀）；
 * - 中泳道：三维域扭曲单纯形噪声与正弦时间阈值驱动平滑消融遮罩，并在两相交界前沿激发出电光冰晶消融辉光带。
 */
export function sapphireJadeDissolveGraph(): Graph {
  const g = new GraphBuilder()

  const pos = g.node('position', 0, 0.6)

  // ── 上泳道：冰翠羊脂清漆玉材质分支 ──────────────────────────────────────────
  const jadeClouds = g.node('simplexNoise', 2, -2.1, {
    signature: 'color',
    params: { seed: 33 },
  })
  const jadeFresnel = g.node('fresnel', 2, -0.5, {
    previewShape: 'sphere',
    params: { power: 5.36, bias: 0.13 },
  })
  const jadeTint = g.node('ramp', 4, -3.2, {
    params: { shadow: '#2d7a64', mid: '#70c4a8', highlight: '#dcfaee', contrast: 1.15 },
  })
  const jadeTrans = g.node('mapRange', 4, -1.9, {
    params: { clamp: true, fromMin: 0, fromMax: 1, toMin: 0.88, toMax: 0.52 },
  })
  const jadeRim = g.node('ramp', 4, -0.5, {
    params: { shadow: '#000000', mid: '#0d362a', highlight: '#4ca68a', contrast: 1.1 },
  })
  const jadeMat = g.node('physicalMaterial', 6, -2.3, {
    params: {
      enableClearcoat: true,
      enableTransmission: true,
      metallic: 0.08,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      ior: 1.58,
      thickness: 1.35,
      attenuationColor: '#3eb890',
      attenuationDistance: 1.1,
      bumpScale: 0.06,
      emissiveIntensity: 0.45,
    },
  })

  // ── 中泳道：三维域扭曲噪声 + 时间消融遮罩与晶化前沿辉光 ─────────────────────
  const dissolveScale = g.node('product', 1, 0.8, { params: { b: 1.42 } })
  const warpedCoord = g.node('add', 2, 0.8)
  const dissolveField = g.node('simplexNoise', 3, 0.8, {
    signature: 'color',
    params: { seed: 58 },
  })

  const clock = g.node('time', 1, 1.9, { params: { speed: 0.72 } })
  const wave = g.node('sin', 2, 1.9)
  const threshold = g.node('mapRange', 3, 1.9, {
    params: { clamp: false, fromMin: -1, fromMax: 1, toMin: -0.06, toMax: 1.06 },
  })

  const diff = g.node('subtract', 4, 1.2)
  const dissolveMask = g.node('wgsl.smoothstep', 5, 0.8, {
    params: { a: -0.038, b: 0.038 },
  })
  const distToEdge = g.node('abs', 5, 1.8)
  const edgeBand = g.node('wgsl.smoothstep', 6, 1.35, {
    params: { a: 0.056, b: 0.003 },
  })
  const edgeRamp = g.node('ramp', 7, 1.8, {
    params: { shadow: '#000000', mid: '#1888ff', highlight: '#c6ffff', contrast: 1.35 },
  })
  const edgeGlow = g.node('product', 8, 1.5, { params: { b: 2.4 } })

  // ── 下泳道：清透淡冰蓝刚玉宝石材质分支 ──────────────────────────────────────
  const crystalScale = g.node('product', 1, 3.8, { params: { b: 2.4 } })
  const crystalCells = g.node('voronoiNoise', 2, 3.8, {
    signature: 'color',
    params: { jitter: 0.85, seed: 21 },
  })
  const facetEdge = g.node('subtract', 3, 3.8)
  const sapphireFresnel = g.node('fresnel', 2, 5.4, {
    previewShape: 'sphere',
    params: { power: 4.8, bias: 0.04 },
  })
  const sapphireTint = g.node('ramp', 4, 3.5, {
    params: { shadow: '#dceeff', mid: '#f0f8ff', highlight: '#ffffff', contrast: 1.08 },
  })
  const sapphireRim = g.node('ramp', 4, 5.2, {
    params: { shadow: '#000000', mid: '#3a7bd5', highlight: '#d8f3ff', contrast: 1.15 },
  })
  const sapphireMat = g.node('physicalMaterial', 6, 3.2, {
    params: {
      enableClearcoat: true,
      enableTransmission: true,
      metallic: 0,
      roughness: 0.008,
      clearcoat: 1.0,
      clearcoatRoughness: 0.005,
      transmission: 1.0,
      ior: 1.76,
      thickness: 0.85,
      attenuationColor: '#8cc4ff',
      attenuationDistance: 1.85,
      dispersion: 2.4,
      bumpScale: 0.008,
      envMapIntensity: 1.28,
      emissiveIntensity: 0.14,
    },
  })

  // ── 终点汇流：玉石与蓝宝石相变混合 + 消融晶化前沿发光 ──────────────────────
  const blendedGem = g.node('mix', 7, 0.2)
  const finalLit = g.node('add', 9, 0.5)
  const matOut = g.node('materialOutput', 10, 0.5)

  // 连线：冰翠羊脂清漆玉
  g.link(pos, jadeClouds, 'coord')
  g.link(jadeClouds, jadeTint, 'factor')
  g.link(jadeClouds, jadeTrans, 'value')
  g.link(jadeFresnel, jadeRim, 'factor')
  g.link(jadeTint, jadeMat, 'baseColor')
  g.link(jadeTrans, jadeMat, 'transmission')
  g.link(jadeClouds, jadeMat, 'height')
  g.link(jadeRim, jadeMat, 'emissive')

  // 连线：晶莹皇家蓝宝石
  g.link(pos, crystalScale, 'a')
  g.link(crystalScale, crystalCells, 'coord')
  g.link(crystalCells, facetEdge, 'a', 'f2')
  g.link(crystalCells, facetEdge, 'b', 'f1')
  g.link(facetEdge, sapphireTint, 'factor')
  g.link(sapphireFresnel, sapphireRim, 'factor')
  g.link(sapphireTint, sapphireMat, 'baseColor')
  g.link(facetEdge, sapphireMat, 'height')
  g.link(sapphireRim, sapphireMat, 'emissive')

  // 连线：三维噪声 + 时间消融动画与前沿辉光
  g.link(pos, dissolveScale, 'a')
  g.link(dissolveScale, warpedCoord, 'a')
  g.link(jadeClouds, warpedCoord, 'b')
  g.link(warpedCoord, dissolveField, 'coord')

  g.link(clock, wave, 'a')
  g.link(wave, threshold, 'value')
  g.link(dissolveField, diff, 'a')
  g.link(threshold, diff, 'b')

  g.link(diff, dissolveMask, 'c')
  g.link(diff, distToEdge, 'a')
  g.link(distToEdge, edgeBand, 'c')
  g.link(edgeBand, edgeRamp, 'factor')
  g.link(edgeRamp, edgeGlow, 'a')

  // 连线：双材质相变混合并叠加消融晶化光边
  g.link(jadeMat, blendedGem, 'a')
  g.link(sapphireMat, blendedGem, 'b')
  g.link(dissolveMask, blendedGem, 'factor')
  g.link(blendedGem, finalLit, 'a')
  g.link(edgeGlow, finalLit, 'b')
  g.link(finalLit, matOut, 'color')

  return g.build()
}
