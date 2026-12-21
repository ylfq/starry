/**
 * 流体与噪声类动态着色器案例节点图（极光域扭曲、熔岩裂晶、虹彩液态膜、深海焦散光网）。
 * 核心纯运算场均封装为自定义聚合节点，由外层着色器传入 UV 与时间驱动。
 */

import { buildAggregateShaderPayload, GraphBuilder, type ShowcasePayload } from './GraphBuilder'

/** 01 极光域扭曲：双层 3D 单纯形域扭曲驱动 3D 柏林脊状极光帷幕。 */
export function auroraWarpCase(): ShowcasePayload {
  const g = new GraphBuilder()

  // 自定义输入选择器：分别在各自泳道引入二维坐标与时间标量
  const coordIn = g.aggInput('coord', 'uv', 0, -1.2)
  const timeIn = g.aggInput('time', 'scalar', 0, 1.0)
  const scale = g.node('product', 1, -1.2, { signature: 'uv', params: { b: [3.2, 2.3] } })

  // 中上通道：第一层域扭曲坐标与 X 扭曲噪声
  const uvSplit = g.node('split', 2, 0.2)
  const coord1 = g.node('combine', 3, 0.2, { signature: 'color' })
  const warpX = g.node('simplexNoise', 4, 0.2, { signature: 'color', params: { seed: 11 } })

  // 中下通道：偏移坐标与 Y 扭曲噪声
  const coord2 = g.node('add', 4, 1.5, { signature: 'color', params: { b: [3.7, 1.9, 0.55] } })
  const warpY = g.node('simplexNoise', 5, 1.5, { signature: 'color', params: { seed: 29 } })

  // 汇总域扭曲向量并叠加到缩放后的 UV
  const warpVec = g.node('combine', 6, 0.2)
  const warpDelta = g.node('wgsl.fma', 7, 0.2, { signature: 'uv', params: { b: [1.85, 1.85], c: [-0.925, -0.925] } })
  const warpedUV = g.node('add', 8, -0.4, { signature: 'uv' })
  const warpedSplit = g.node('split', 9, -0.4)
  const warpedCoord = g.node('combine', 10, -0.2, { signature: 'color' })

  // 三维柏林流场 -> 脊状极光主线（上）与紫色色带（中）、融合因子（下）
  const flow = g.node('perlinNoise', 11, -0.2, { signature: 'color', params: { seed: 7 } })
  const centered = g.node('wgsl.fma', 12, -0.8, { params: { b: 2, c: -1 } })
  const ridgeAbs = g.node('abs', 13, -0.8)
  const ridgeInv = g.node('subtract', 14, -0.8, { params: { a: 1 } })
  const ridgeGlow = g.node('wgsl.pow', 15, -0.8, { params: { b: 2.3 } })

  const rampTeal = g.node('ramp', 16, -0.8, {
    params: { shadow: '#040914', mid: '#0d7e73', highlight: '#82ffe2', contrast: 1.3 },
  })
  const rampViolet = g.node('ramp', 16, 0.5, {
    params: { shadow: '#09061c', mid: '#5d2ca8', highlight: '#ff70d9', contrast: 1.35 },
  })
  const blendFactor = g.node('wgsl.smoothstep', 16, 1.7, { params: { a: 0.28, b: 0.78 } })
  const finalMix = g.node('mix', 17, 0.5)
  const output = g.aggOutput(18, 0.5)

  g.link(coordIn, scale, 'a')
  g.link(scale, uvSplit, 'a')
  g.link(uvSplit, coord1, 'a', 'x')
  g.link(uvSplit, coord1, 'b', 'y')
  g.link(timeIn, coord1, 'c')

  g.link(coord1, warpX, 'coord')
  g.link(coord1, coord2, 'a')
  g.link(coord2, warpY, 'coord')

  g.link(warpX, warpVec, 'a')
  g.link(warpY, warpVec, 'b')
  g.link(warpVec, warpDelta, 'a')
  g.link(scale, warpedUV, 'a')
  g.link(warpDelta, warpedUV, 'b')
  g.link(warpedUV, warpedSplit, 'a')
  g.link(warpedSplit, warpedCoord, 'a', 'x')
  g.link(warpedSplit, warpedCoord, 'b', 'y')
  g.link(timeIn, warpedCoord, 'c')

  g.link(warpedCoord, flow, 'coord')
  g.link(flow, centered, 'a')
  g.link(centered, ridgeAbs, 'a')
  g.link(ridgeAbs, ridgeInv, 'b')
  g.link(ridgeInv, ridgeGlow, 'a')

  g.link(ridgeGlow, rampTeal, 'factor')
  g.link(flow, rampViolet, 'factor')
  g.link(warpY, blendFactor, 'c')

  g.link(rampTeal, finalMix, 'a')
  g.link(rampViolet, finalMix, 'b')
  g.link(blendFactor, finalMix, 'factor')
  g.link(finalMix, output, 'color')

  return buildAggregateShaderPayload({
    id: 'aurora-warp-fx',
    name: '极光域扭曲场',
    en: 'Aurora Warp Field',
    color: '#6ef5d2',
    description: '双层 3D 单纯形域扭曲驱动 3D 柏林脊状极光帷幕的纯运算自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.24,
    material: 'basic',
  })
}

/** 03 熔岩裂晶：3D 单纯形扰动 3D 细胞噪声，在黑曜石裂隙中涌动炽热岩浆脉冲。 */
export function moltenCausticsCase(): ShowcasePayload {
  const g = new GraphBuilder()

  const coordIn = g.aggInput('coord', 'uv', 0, -0.3)
  const timeIn = g.aggInput('time', 'scalar', 0, 1.5)
  const scale = g.node('product', 1, -1.2, { signature: 'uv', params: { b: [5.2, 5.2] } })
  const uvSplit = g.node('split', 2, -1.2)

  // 中行低频 3D 扰动：生成有机熔岩断层偏移
  const lowScale = g.node('product', 1, 0.6, { signature: 'uv', params: { b: [2.3, 2.3] } })
  const lowSplit = g.node('split', 2, 0.6)
  const tWarp = g.node('product', 3, 1.5, { params: { b: 0.55 } })
  const warpCoord = g.node('combine', 4, 0.8, { signature: 'color' })
  const organic = g.node('simplexNoise', 5, 0.8, { signature: 'color', params: { seed: 4 } })
  const warpAmt = g.node('wgsl.fma', 6, 0.2, { params: { b: 1.45, c: -0.725 } })

  // 组合 3D Voronoi 采样坐标
  const warpedX = g.node('add', 7, -1.2)
  const warpedY = g.node('add', 7, -0.3)
  const vorCoord = g.node('combine', 8, 0.0, { signature: 'color' })
  const voronoi = g.node('voronoiNoise', 9, 0.0, { signature: 'color', params: { jitter: 0.92, seed: 1 } })

  // 三路输出紧贴 Voronoi 右侧同列展开：f1 余烬(上) / f2-f1 裂隙(中) / cell 脉动(下)
  const ember = g.node('wgsl.fma', 10, -1.3, { params: { b: -0.18, c: 0.2 } })

  const edge = g.node('subtract', 10, -0.1)
  const crackMask = g.node('wgsl.smoothstep', 11, -0.1, { params: { a: 0, b: 0.19 } })
  const crack = g.node('subtract', 12, -0.1, { params: { a: 1 } })

  const tPulse = g.node('product', 9, 2.2, { params: { b: 4.5 } })
  const cellPhase = g.node('wgsl.fma', 10, 1.2, { params: { b: 6.283 } })
  const pulseSin = g.node('sin', 11, 1.2)
  const pulseAmp = g.node('wgsl.fma', 12, 1.2, { params: { b: 0.22, c: 0.82 } })
  const glowingCrack = g.node('product', 13, 0.4)

  // 汇合热场并映射岩浆色带
  const heatRaw = g.node('add', 14, -0.2)
  const heat = g.node('wgsl.saturate', 15, -0.2)
  const magmaRamp = g.node('ramp', 16, -0.35, {
    params: { shadow: '#0d090f', mid: '#e0360f', highlight: '#fff5b0', contrast: 1.38 },
  })
  const output = g.aggOutput(17, -0.2)

  g.link(coordIn, scale, 'a')
  g.link(scale, uvSplit, 'a')

  g.link(coordIn, lowScale, 'a')
  g.link(lowScale, lowSplit, 'a')
  g.link(timeIn, tWarp, 'a')
  g.link(lowSplit, warpCoord, 'a', 'x')
  g.link(lowSplit, warpCoord, 'b', 'y')
  g.link(tWarp, warpCoord, 'c')
  g.link(warpCoord, organic, 'coord')

  g.link(organic, warpAmt, 'a')
  g.link(uvSplit, warpedX, 'a', 'x')
  g.link(warpAmt, warpedX, 'b')
  g.link(uvSplit, warpedY, 'a', 'y')
  g.link(warpAmt, warpedY, 'b')
  g.link(warpedX, vorCoord, 'a')
  g.link(warpedY, vorCoord, 'b')
  g.link(timeIn, vorCoord, 'c')
  g.link(vorCoord, voronoi, 'coord')

  g.link(voronoi, edge, 'a', 'f2')
  g.link(voronoi, edge, 'b', 'f1')
  g.link(edge, crackMask, 'c')
  g.link(crackMask, crack, 'b')

  g.link(timeIn, tPulse, 'a')
  g.link(voronoi, cellPhase, 'a', 'cell')
  g.link(tPulse, cellPhase, 'c')
  g.link(cellPhase, pulseSin, 'a')
  g.link(pulseSin, pulseAmp, 'a')
  g.link(crack, glowingCrack, 'a')
  g.link(pulseAmp, glowingCrack, 'b')

  g.link(voronoi, ember, 'a', 'f1')
  g.link(glowingCrack, heatRaw, 'a')
  g.link(ember, heatRaw, 'b')
  g.link(heatRaw, heat, 'a')
  g.link(heat, magmaRamp, 'factor')
  g.link(magmaRamp, output, 'color')

  return buildAggregateShaderPayload({
    id: 'molten-caustics-fx',
    name: '熔岩裂晶场',
    en: 'Molten Magma Field',
    color: '#ff6e3b',
    description: '3D 单纯形扰动 3D Voronoi 晶格并调制 F2 − F1 熔浆脉冲裂隙的纯运算自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.42,
    material: 'basic',
  })
}

/** 04 虹彩液态膜：多层 3D 噪声扭曲 + 解析余弦薄膜干涉全光谱。 */
export function iridescentSilkCase(): ShowcasePayload {
  const g = new GraphBuilder()

  const coordIn = g.aggInput('coord', 'uv', 0, -2.0)
  const timeIn = g.aggInput('time', 'scalar', 0, 1.3)
  const scale = g.node('product', 1, -2.0, { signature: 'uv', params: { b: [2.6, 2.6] } })
  const scale3 = g.node('product', 8, -2.0, { signature: 'uv', params: { b: [1.85, 1.85] } })
  const s3Split = g.node('split', 9, -2.0)

  // 第一层 3D 单纯形
  const uvSplit = g.node('split', 2, -0.9)
  const c1 = g.node('combine', 3, 0.8, { signature: 'color' })
  const n1 = g.node('simplexNoise', 4, 0.8, { signature: 'color', params: { seed: 3 } })
  const warp1 = g.node('product', 5, 0.35, { params: { b: 1.7 } })

  // 第二层经 n1 扭曲的 3D 柏林噪声
  const x2 = g.node('add', 6, -1.2)
  const y2 = g.node('subtract', 6, -0.3)
  const z2 = g.node('wgsl.fma', 6, 1.25, { params: { b: 1.2, c: 2.4 } })
  const c2 = g.node('combine', 7, -0.6, { signature: 'color' })
  const n2 = g.node('perlinNoise', 8, -0.6, { signature: 'color', params: { seed: 17 } })
  const warp2 = g.node('product', 9, -1.2, { params: { b: 1.6 } })

  // 第三层高光波纹 3D 单纯形
  const x3 = g.node('add', 10, -1.6)
  const y3 = g.node('add', 10, 0.35)
  const c3 = g.node('combine', 11, 0.6, { signature: 'color' })
  const n3 = g.node('simplexNoise', 12, 1.0, { signature: 'color', params: { seed: 42 } })

  // 薄膜光程差 -> 余弦 RGB 干涉光谱（上中）与高光调制（下）
  const tDrift = g.node('product', 12, 2.5, { params: { b: 0.4 } })
  const pPart = g.node('wgsl.fma', 13, -0.6, { params: { b: 1.55 } })
  const phase = g.node('wgsl.fma', 14, 0.1, { params: { b: 0.9 } })
  const rgbPhase = g.node('wgsl.fma', 15, 0.1, {
    signature: 'color',
    params: { b: [6.283, 6.283, 6.283], c: [0.0, 1.12, 2.24] },
  })
  const spectrumCos = g.node('cos', 16, 0.1, { signature: 'color' })
  const spectrum = g.node('wgsl.fma', 17, 0.1, {
    signature: 'color',
    params: { b: [0.46, 0.44, 0.48], c: [0.5, 0.48, 0.54] },
  })

  // 液态金属丝绸高光调制
  const sheenStep = g.node('wgsl.smoothstep', 16, 1.2, { params: { a: 0.16, b: 0.86 } })
  const sheen = g.node('wgsl.fma', 17, 1.2, { params: { b: 0.92, c: 0.18 } })
  const lit = g.node('product', 18, 0.4, { signature: 'color' })
  const output = g.aggOutput(19, 0.4)

  g.link(coordIn, scale, 'a')
  g.link(scale, uvSplit, 'a')
  g.link(uvSplit, c1, 'a', 'x')
  g.link(uvSplit, c1, 'b', 'y')
  g.link(timeIn, c1, 'c')
  g.link(c1, n1, 'coord')

  g.link(n1, warp1, 'a')
  g.link(uvSplit, x2, 'a', 'x')
  g.link(warp1, x2, 'b')
  g.link(uvSplit, y2, 'a', 'y')
  g.link(warp1, y2, 'b')
  g.link(timeIn, z2, 'a')
  g.link(x2, c2, 'a')
  g.link(y2, c2, 'b')
  g.link(z2, c2, 'c')
  g.link(c2, n2, 'coord')

  g.link(scale, scale3, 'a')
  g.link(scale3, s3Split, 'a')
  g.link(n2, warp2, 'a')
  g.link(s3Split, x3, 'a', 'x')
  g.link(warp2, x3, 'b')
  g.link(s3Split, y3, 'a', 'y')
  g.link(warp1, y3, 'b')
  g.link(x3, c3, 'a')
  g.link(y3, c3, 'b')
  g.link(timeIn, c3, 'c')
  g.link(c3, n3, 'coord')

  g.link(timeIn, tDrift, 'a')
  g.link(n2, pPart, 'a')
  g.link(tDrift, pPart, 'c')
  g.link(n3, phase, 'a')
  g.link(pPart, phase, 'c')
  g.link(phase, rgbPhase, 'a')
  g.link(rgbPhase, spectrumCos, 'a')
  g.link(spectrumCos, spectrum, 'a')

  g.link(n3, sheenStep, 'c')
  g.link(sheenStep, sheen, 'a')
  g.link(spectrum, lit, 'a')
  g.link(sheen, lit, 'b')
  g.link(lit, output, 'color')

  return buildAggregateShaderPayload({
    id: 'iridescent-silk-fx',
    name: '虹彩液态膜场',
    en: 'Iridescent Silk Field',
    color: '#c084fc',
    description: '三层 3D 噪声级联扭曲与解析余弦 RGB 薄膜干涉光谱自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.34,
    material: 'basic',
  })
}

/** 06 深海焦散光网：双层反向漂移 3D Voronoi 折射光丝交汇闪耀。 */
export function oceanCausticsCase(): ShowcasePayload {
  const g = new GraphBuilder()

  const timeInA = g.aggInput('time', 'scalar', 0.8, -1.1)
  const coordIn = g.aggInput('coord', 'uv', 0.8, 0.8)
  const timeInB = g.aggInput('time', 'scalar', 0.8, 2.5)
  const uvSplit = g.node('split', 2, 0.8)

  // 层 1（上方通道）：5.0 频率 3D 细胞光丝
  const driftA1 = g.node('product', 2, -2.0, { params: { b: 0.2 } })
  const driftA2 = g.node('product', 2, -1.1, { params: { b: -0.14 } })
  const az = g.node('product', 2, -0.1, { params: { b: 0.65 } })
  const ax = g.node('wgsl.fma', 3, -2.1, { params: { b: 5 } })
  const ay = g.node('wgsl.fma', 3, -1.2, { params: { b: 5 } })
  const coordA = g.node('combine', 4, -1.1, { signature: 'color' })
  const vorA = g.node('voronoiNoise', 5, -1.1, { signature: 'color', params: { jitter: 0.96, seed: 2 } })

  // 层 2（下方通道）：6.8 频率反向漂移 3D 细胞光丝
  const driftB1 = g.node('product', 2, 1.6, { params: { b: -0.18 } })
  const driftB2 = g.node('product', 2, 2.5, { params: { b: 0.16 } })
  const bz = g.node('wgsl.fma', 2, 3.7, { params: { b: 0.55, c: 4.2 } })
  const bx = g.node('wgsl.fma', 3, 1.2, { params: { b: 6.8 } })
  const by = g.node('wgsl.fma', 3, 2.1, { params: { b: 6.8 } })
  const coordB = g.node('combine', 4, 2.4, { signature: 'color' })
  const vorB = g.node('voronoiNoise', 5, 2.4, { signature: 'color', params: { jitter: 0.96, seed: 19 } })

  // 锐化折射光丝，并在双层交汇点叠加高亮耀斑
  const silkA = g.node('wgsl.pow', 6, -1.1, { params: { b: 5.2 } })
  const silkB = g.node('wgsl.pow', 6, 1.3, { params: { b: 5.2 } })
  const sum = g.node('add', 7, -0.6)
  const cross = g.node('product', 7, 0.6)
  const sumBoost = g.node('product', 8, -0.6, { params: { b: 0.75 } })
  const flare = g.node('wgsl.fma', 9, 0.0, { params: { b: 3.2 } })
  const caustic = g.node('wgsl.saturate', 10, 0.0)

  const rampAzure = g.node('ramp', 11, -1.7, {
    params: { shadow: '#021629', mid: '#0777a3', highlight: '#d8fffa', contrast: 1.12 },
  })
  const rampLagoon = g.node('ramp', 11, -0.5, {
    params: { shadow: '#03202b', mid: '#14a89e', highlight: '#f2ffff', contrast: 1.14 },
  })
  const finalMix = g.node('mix', 12, 0.1)
  const output = g.aggOutput(13, 0.1)

  g.link(coordIn, uvSplit, 'a')

  g.link(timeInA, driftA1, 'a')
  g.link(timeInA, driftA2, 'a')
  g.link(uvSplit, ax, 'a', 'x')
  g.link(driftA1, ax, 'c')
  g.link(uvSplit, ay, 'a', 'y')
  g.link(driftA2, ay, 'c')
  g.link(timeInA, az, 'a')
  g.link(ax, coordA, 'a')
  g.link(ay, coordA, 'b')
  g.link(az, coordA, 'c')
  g.link(coordA, vorA, 'coord')

  g.link(timeInB, driftB1, 'a')
  g.link(timeInB, driftB2, 'a')
  g.link(uvSplit, bx, 'a', 'x')
  g.link(driftB1, bx, 'c')
  g.link(uvSplit, by, 'a', 'y')
  g.link(driftB2, by, 'c')
  g.link(timeInB, bz, 'a')
  g.link(bx, coordB, 'a')
  g.link(by, coordB, 'b')
  g.link(bz, coordB, 'c')
  g.link(coordB, vorB, 'coord')

  g.link(vorA, silkA, 'a', 'f1')
  g.link(vorB, silkB, 'a', 'f1')
  g.link(silkA, sum, 'a')
  g.link(silkB, sum, 'b')
  g.link(silkA, cross, 'a')
  g.link(silkB, cross, 'b')
  g.link(sum, sumBoost, 'a')
  g.link(cross, flare, 'a')
  g.link(sumBoost, flare, 'c')
  g.link(flare, caustic, 'a')

  g.link(caustic, rampAzure, 'factor')
  g.link(caustic, rampLagoon, 'factor')
  g.link(rampAzure, finalMix, 'a')
  g.link(rampLagoon, finalMix, 'b')
  g.link(vorB, finalMix, 'factor', 'f1')
  g.link(finalMix, output, 'color')

  return buildAggregateShaderPayload({
    id: 'ocean-caustics-fx',
    name: '深海焦散光网',
    en: 'Oceanic Caustics',
    color: '#38bdf8',
    description: '双层反向漂移 3D Voronoi 折射光丝与聚焦耀斑自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.58,
    material: 'basic',
  })
}
