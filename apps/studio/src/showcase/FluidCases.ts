/**
 * 流体与噪声类动态着色器案例节点图（极光域扭曲、熔岩裂晶、虹彩液态膜、深海焦散光网）。
 * 核心纯运算场均封装为自定义聚合节点，由外层着色器传入 UV 与时间驱动。
 */

import { aggregateKindOf, withScopedAggregates, type AggregateNodeDef } from '../graph'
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

/**
 * 03 熔岩裂晶：纯三维局部坐标构建的深渊黑曜解理晶体 + 缓升 3D 热对流暗红熔脉，
 * 细微裂纹仅沿主裂谷周围自然分叉并渐隐入深邃黑曜晶壳，外层结合柔光清漆物理材质与克制 RNM 法线。
 */
export function moltenCausticsCase(): ShowcasePayload {
  const g = new GraphBuilder()

  const coordIn = g.aggInput('coord', 'color', 0, -0.4)
  const timeIn = g.aggInput('time', 'scalar', 0, 2.2)

  // 1. 静态三维构造扭曲：形成自然柔和的火山玻璃折断纹理
  const warpScale = g.node('product', 1, -1.6, { signature: 'color', params: { b: [1.55, 1.55, 1.55] } })
  const warpNoiseA = g.node('simplexNoise', 2, -1.9, { signature: 'color', params: { seed: 11 } })
  const warpShift = g.node('add', 2, -0.9, { signature: 'color', params: { b: [4.3, 2.1, 7.9] } })
  const warpNoiseB = g.node('simplexNoise', 3, -0.9, { signature: 'color', params: { seed: 27 } })
  const warpMix = g.node('wgsl.fma', 4, -1.6, { params: { b: 0.46, c: -0.23 } })
  const warpSub = g.node('wgsl.fma', 4, -0.9, { params: { b: 0.36, c: -0.18 } })
  const warpVec = g.node('combine', 5, -1.2, { signature: 'color' })

  // 2. 双尺度 3D Voronoi 解理晶格：主构造裂谷（1.85）+ 伴生支脉（4.1）
  const mainScale = g.node('product', 5, -2.3, { signature: 'color', params: { b: [1.85, 1.85, 1.85] } })
  const mainCoord = g.node('add', 6, -1.8, { signature: 'color' })
  const vorMain = g.node('voronoiNoise', 7, -1.8, { signature: 'color', params: { jitter: 0.94, seed: 3 } })

  const fineScale = g.node('product', 5, 0.2, { signature: 'color', params: { b: [4.1, 4.1, 4.1] } })
  const fineCoord = g.node('add', 6, 0.2, { signature: 'color' })
  const vorFine = g.node('voronoiNoise', 7, 0.2, { signature: 'color', params: { jitter: 0.92, seed: 19 } })

  // 3. 细腻主熔核、宽阔柔和深红次表面热晕，以及仅在主裂谷周围分叉渐隐的微裂纹
  const edgeMain = g.node('subtract', 8, -1.8)
  const coreMaskInv = g.node('wgsl.smoothstep', 9, -2.2, { params: { a: 0.004, b: 0.044 } })
  const primaryCore = g.node('subtract', 10, -2.2, { params: { a: 1 } })
  const primaryCoreWeight = g.node('product', 11, -2.2, { params: { b: 0.78 } })

  const haloMaskInv = g.node('wgsl.smoothstep', 9, -1.2, { params: { a: 0.012, b: 0.25 } })
  const haloLinear = g.node('subtract', 10, -1.2, { params: { a: 1 } })
  const primaryHalo = g.node('wgsl.pow', 11, -1.2, { params: { b: 1.85 } })
  const haloWeight = g.node('product', 12, -1.2, { params: { b: 0.44 } })

  const edgeFine = g.node('subtract', 8, 0.2)
  const fineMaskInv = g.node('wgsl.smoothstep', 9, 0.2, { params: { a: 0.003, b: 0.036 } })
  const microRaw = g.node('subtract', 10, 0.2, { params: { a: 1 } })
  const microNearMain = g.node('product', 11, 0.2)
  const microWeight = g.node('product', 12, 0.2, { params: { b: 0.36 } })

  // 4. 缓升 3D 热对流波 + 低频晶胞呼吸脉动（深红余烬与炽橙热心柔和过渡）
  const waveScale = g.node('product', 5, 1.8, { signature: 'color', params: { b: [1.9, 1.5, 1.9] } })
  const riseY = g.node('product', 5, 2.7, { params: { b: -0.52 } })
  const riseZ = g.node('product', 5, 3.5, { params: { b: 0.22 } })
  const riseVec = g.node('combine', 6, 2.9, { signature: 'color', params: { a: 0 } })
  const waveCoord = g.node('add', 7, 2.1, { signature: 'color' })
  const thermalWave = g.node('simplexNoise', 8, 2.1, { signature: 'color', params: { seed: 41 } })

  const tPulse = g.node('product', 7, 3.3, { params: { b: 1.85 } })
  const cellPhase = g.node('wgsl.fma', 8, 3.2, { params: { b: 6.283 } })
  const pulseSin = g.node('sin', 9, 3.2)
  const pulseNorm = g.node('wgsl.fma', 10, 3.2, { params: { b: 0.24, c: 0.72 } })
  const waveBoost = g.node('wgsl.fma', 10, 2.1, { params: { b: 0.56, c: 0.42 } })
  const heatMod = g.node('product', 11, 2.5)

  // 5. 汇合深邃熔岩热场 -> 克制饱和的暗血红至熔琥珀色带（杜绝过曝惨白）
  const mainSum = g.node('add', 13, -1.7)
  const allVeins = g.node('add', 14, -0.8)
  const heatedVeins = g.node('product', 15, -0.3)
  const magmaEnergy = g.node('wgsl.saturate', 16, -0.3)
  const magmaRamp = g.node('ramp', 17, -0.3, {
    params: { shadow: '#000000', mid: '#8c1507', highlight: '#ff731c', contrast: 1.32 },
  })
  const gateScale = g.node('product', 16, 0.8, { params: { b: 3.8 } })
  const emissiveGate = g.node('wgsl.saturate', 17, 0.8)
  const pureEmissive = g.node('product', 18, 0.1, { signature: 'color' })

  // 6. 深渊黑曜晶壳基色（沉稳内敛的玄黑至暗熏岩，烘托深层暗红熔脉）
  const crustTintFactor = g.node('wgsl.mix', 14, -2.6, { params: { c: 0.35 } })
  const crustRamp = g.node('ramp', 16, -2.6, {
    params: { shadow: '#05060a', mid: '#0e1018', highlight: '#1d1a24', contrast: 1.15 },
  })

  // 7. 柔和凹陷岩壳高度场：主裂谷平滑下沉 + 主裂缝周边浅刻支脉
  const mainCliff = g.node('wgsl.smoothstep', 12, -3.5, { params: { a: 0.008, b: 0.18 } })
  const microDip = g.node('wgsl.fma', 13, 0.8, { params: { b: -0.18, c: 1.0 } })
  const crustHeight = g.node('product', 15, -3.5)

  const output = g.aggOutput(19, -1.2)

  // 构造扭曲连线
  g.link(coordIn, warpScale, 'a')
  g.link(warpScale, warpNoiseA, 'coord')
  g.link(warpScale, warpShift, 'a')
  g.link(warpShift, warpNoiseB, 'coord')
  g.link(warpNoiseA, warpMix, 'a')
  g.link(warpNoiseB, warpSub, 'a')
  g.link(warpMix, warpVec, 'a')
  g.link(warpSub, warpVec, 'b')
  g.link(warpMix, warpVec, 'c')

  // 双尺度 3D Voronoi 连线
  g.link(coordIn, mainScale, 'a')
  g.link(mainScale, mainCoord, 'a')
  g.link(warpVec, mainCoord, 'b')
  g.link(mainCoord, vorMain, 'coord')

  g.link(coordIn, fineScale, 'a')
  g.link(fineScale, fineCoord, 'a')
  g.link(warpVec, fineCoord, 'b')
  g.link(fineCoord, vorFine, 'coord')

  // 裂隙、深红热晕与局部伴生支脉连线
  g.link(vorMain, edgeMain, 'a', 'f2')
  g.link(vorMain, edgeMain, 'b', 'f1')
  g.link(edgeMain, coreMaskInv, 'c')
  g.link(coreMaskInv, primaryCore, 'b')
  g.link(primaryCore, primaryCoreWeight, 'a')

  g.link(edgeMain, haloMaskInv, 'c')
  g.link(haloMaskInv, haloLinear, 'b')
  g.link(haloLinear, primaryHalo, 'a')
  g.link(primaryHalo, haloWeight, 'a')

  g.link(vorFine, edgeFine, 'a', 'f2')
  g.link(vorFine, edgeFine, 'b', 'f1')
  g.link(edgeFine, fineMaskInv, 'c')
  g.link(fineMaskInv, microRaw, 'b')
  g.link(microRaw, microNearMain, 'a')
  g.link(primaryHalo, microNearMain, 'b')
  g.link(microNearMain, microWeight, 'a')

  // 3D 热对流与脉动连线
  g.link(coordIn, waveScale, 'a')
  g.link(timeIn, riseY, 'a')
  g.link(timeIn, riseZ, 'a')
  g.link(riseY, riseVec, 'b')
  g.link(riseZ, riseVec, 'c')
  g.link(waveScale, waveCoord, 'a')
  g.link(riseVec, waveCoord, 'b')
  g.link(waveCoord, thermalWave, 'coord')
  g.link(thermalWave, waveBoost, 'a')

  g.link(timeIn, tPulse, 'a')
  g.link(vorMain, cellPhase, 'a', 'cell')
  g.link(tPulse, cellPhase, 'c')
  g.link(cellPhase, pulseSin, 'a')
  g.link(pulseSin, pulseNorm, 'a')
  g.link(waveBoost, heatMod, 'a')
  g.link(pulseNorm, heatMod, 'b')

  // 自发光输出连线
  g.link(primaryCoreWeight, mainSum, 'a')
  g.link(haloWeight, mainSum, 'b')
  g.link(mainSum, allVeins, 'a')
  g.link(microWeight, allVeins, 'b')
  g.link(allVeins, heatedVeins, 'a')
  g.link(heatMod, heatedVeins, 'b')
  g.link(heatedVeins, magmaEnergy, 'a')
  g.link(magmaEnergy, magmaRamp, 'factor')
  g.link(magmaEnergy, gateScale, 'a')
  g.link(gateScale, emissiveGate, 'a')
  g.link(magmaRamp, pureEmissive, 'a')
  g.link(emissiveGate, pureEmissive, 'b')

  // 深渊黑曜晶壳基色与高度场连线
  g.link(vorMain, crustTintFactor, 'a', 'f1')
  g.link(warpNoiseA, crustTintFactor, 'b')
  g.link(crustTintFactor, crustRamp, 'factor')

  g.link(edgeMain, mainCliff, 'c')
  g.link(microNearMain, microDip, 'a')
  g.link(mainCliff, crustHeight, 'a')
  g.link(microDip, crustHeight, 'b')

  g.link(crustRamp, output, 'color')
  g.link(pureEmissive, output, 'emissive')
  g.link(crustHeight, output, 'height')

  const aggregate: AggregateNodeDef = {
    id: 'molten-caustics-fx',
    name: '熔岩裂晶场',
    en: 'Molten Magma Crystal',
    color: '#ff6e3b',
    description:
      '纯三维坐标深渊黑曜解理与局部伴生微脉自定义节点，独立输出黑曜晶壳基色、克制暗红熔浆发光与柔和凹陷高度场。',
    inputs: [
      {
        key: 'coord',
        label: '三维坐标',
        type: 'color',
        defaultValue: [0, 0, 0],
        previewSource: 'position',
        description: '输入三维局部空间坐标，无缝包裹任意 3D 晶体与几何体',
      },
      {
        key: 'time',
        label: '时间',
        type: 'scalar',
        defaultValue: 0,
        previewSource: 'time',
        description: '驱动裂隙深处 3D 热对流缓升与余烬呼吸脉动',
      },
    ],
    outputs: [
      {
        key: 'color',
        label: '晶壳基色',
        type: 'color',
        description: '深渊黑曜石与熏烟火山玻璃晶壳的低反照率基色',
      },
      {
        key: 'emissive',
        label: '熔浆发光',
        type: 'color',
        description: '藏于解理缝隙与伴生支脉深处的暗红至熔琥珀自发光色',
      },
      {
        key: 'height',
        label: '裂隙高度',
        type: 'scalar',
        description: '晶壳平缓凸起（1）与主裂谷凹槽（0）的标量高度场',
      },
    ],
    graph: g.build(),
  }

  // 外层 3D 深邃黑曜晶体着色器：柔光清漆 + 细腻 RNM 法线 + 克制暗红菲涅尔余辉
  const outerGraph = withScopedAggregates([aggregate], () => {
    const outer = new GraphBuilder()

    const pos = outer.node('geometry', 0, 0)
    const clock = outer.node('time', -0.95, 1.0)
    const clockScaled = outer.node('product', 0, 1.0, { params: { b: 0.56 } })
    const aggNode = outer.node(aggregateKindOf(aggregate.id), 1.05, 0.15, {
      id: `${aggregate.id}-1`,
      preview: true,
    })

    // 缎面火山玻璃粗糙度与柔光清漆遮罩（避免镜面蓝光抢戏与塑料反光）
    const roughMap = outer.node('wgsl.fma', 2.2, -0.75, { params: { b: -0.26, c: 0.54 } })
    const coatMask = outer.node('wgsl.fma', 2.2, 0.15, { params: { b: 0.42, c: 0.02 } })

    // 克制温润的 RNM 双层法线：柔和裂隙斜坡 + 低频暗纹岩肌（无碎亮点噪点）
    const fissureNormal = outer.node('heightToNormal', 2.2, 1.15, { params: { strength: 1.35 } })
    const microPos = outer.node('product', 1.05, 2.25, { signature: 'color', params: { b: [7.2, 7.2, 7.2] } })
    const microGrain = outer.node('simplexNoise', 2.0, 2.25, { signature: 'color', params: { seed: 31 } })
    const microNormal = outer.node('heightToNormal', 2.95, 2.25, { params: { strength: 0.34 } })
    const rnmNormal = outer.node('normalBlend', 3.7, 1.45, { params: { weight: 0.42 } })

    // 极克制的深红暗影菲涅尔轮廓微光，保留沉稳暗部体量
    const rimFresnel = outer.node('fresnel', 2.2, 3.25, {
      previewShape: 'sphere',
      params: { power: 5.2, bias: 0.01 },
    })
    const rimEmber = outer.node('ramp', 3.2, 3.25, {
      params: { shadow: '#000000', mid: '#140202', highlight: '#4a0b06', contrast: 1.15 },
    })
    const totalEmissive = outer.node('add', 4.2, 2.55, { signature: 'color' })

    const crystalMat = outer.node('physicalMaterial', 5.05, 0.35, {
      params: {
        enableClearcoat: true,
        metallic: 0.08,
        roughness: 0.3,
        clearcoat: 0.44,
        clearcoatRoughness: 0.18,
        ior: 1.56,
        normalScale: 0.95,
        emissiveIntensity: 1.85,
      },
    })
    const matOut = outer.node('materialOutput', 6.15, 0.35, {
      params: { toneMapped: true },
    })

    outer.link(pos, aggNode, 'coord', 'position')
    outer.link(clock, clockScaled, 'a', 'time')
    outer.link(clockScaled, aggNode, 'time')

    outer.link(aggNode, roughMap, 'a', 'height')
    outer.link(aggNode, coatMask, 'a', 'height')
    outer.link(aggNode, fissureNormal, 'height', 'height')

    outer.link(pos, microPos, 'a', 'position')
    outer.link(microPos, microGrain, 'coord')
    outer.link(microGrain, microNormal, 'height')
    outer.link(fissureNormal, rnmNormal, 'base')
    outer.link(microNormal, rnmNormal, 'detail')

    outer.link(rimFresnel, rimEmber, 'factor')
    outer.link(aggNode, totalEmissive, 'a', 'emissive')
    outer.link(rimEmber, totalEmissive, 'b')

    outer.link(aggNode, crystalMat, 'baseColor', 'color')
    outer.link(roughMap, crystalMat, 'roughness')
    outer.link(coatMask, crystalMat, 'clearcoat')
    outer.link(rnmNormal, crystalMat, 'normal')
    outer.link(totalEmissive, crystalMat, 'emissive')
    outer.link(crystalMat, matOut, 'color')

    return outer.build()
  })

  return { graph: outerGraph, aggregates: [aggregate] }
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
  g.link(n3, output, 'height')

  return buildAggregateShaderPayload({
    id: 'iridescent-silk-fx',
    name: '虹彩液态膜场',
    en: 'Iridescent Silk Field',
    color: '#c084fc',
    description: '三层 3D 噪声级联扭曲与解析余弦 RGB 薄膜干涉光谱自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.34,
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: {
      scale: -0.22,
      offset: 0.34,
      metallic: 0.28,
      normalStrength: 1.35,
      emissiveIntensity: 0.56,
      displacementScale: 0.14,
      displacementMidlevel: 0.5,
      doubleSide: true,
    },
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
  g.link(caustic, output, 'height')

  return buildAggregateShaderPayload({
    id: 'ocean-caustics-fx',
    name: '深海焦散光网',
    en: 'Oceanic Caustics',
    color: '#38bdf8',
    description: '双层反向漂移 3D Voronoi 折射光丝与聚焦耀斑自定义节点。',
    innerGraph: g.build(),
    timeSpeed: 0.58,
    hasHeightOutput: true,
    material: 'standard',
    roughnessMap: {
      scale: -0.24,
      offset: 0.32,
      metallic: 0.08,
      normalStrength: 1.15,
      emissiveIntensity: 0.78,
      displacementScale: 0.09,
      displacementMidlevel: 0.35,
      doubleSide: true,
    },
  })
}
