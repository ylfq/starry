/**
 * 极坐标与光影类动态着色器案例节点图（星云漩涡、量子干涉波、霓虹万花筒、等离子反应堆）。
 */

import type { Graph } from '../graph'
import { GraphBuilder } from './GraphBuilder'

/** 02 星云漩涡：无缝极坐标对数旋臂 + 3D 单纯形湍流 + 炽热吸积盘环。 */
export function chromaticVortexGraph(): Graph {
  const g = new GraphBuilder()

  // 左侧极坐标拆解：半径居上走廊，角度居中，时间居下走廊
  const uv = g.node('uv', 0, 0.2)
  const centered = g.node('subtract', 1, 0.2, { signature: 'uv', params: { b: [0.5, 0.5] } })
  const radius = g.node('wgsl.length', 2, -1.6, { signature: 'uv->scalar' })
  const xy = g.node('split', 2, 0.2)
  const angle = g.node('wgsl.atan2', 3, 0.2)
  const clock = g.node('time', 2, 2.3, { params: { speed: 0.9 } })

  // 螺旋扭转角：theta + 2.4 / (r + 0.22) - t * 0.9
  const rBias = g.node('add', 3, -0.7, { params: { b: 0.22 } })
  const twistBase = g.node('divide', 4, -0.7, { params: { a: 2.4 } })
  const twistSpin = g.node('subtract', 5, -0.2)
  const swirlAngle = g.node('add', 6, 0.2)

  // 转回无缝二维笛卡尔坐标供 3D 单纯形采样
  const rScale = g.node('product', 7, -0.8, { params: { b: 4.8 } })
  const cosA = g.node('cos', 7, 0.0)
  const sinA = g.node('sin', 7, 0.8)
  const sx = g.node('product', 8, -0.3)
  const sy = g.node('product', 8, 0.5)
  const tSlow = g.node('product', 8, 1.4, { params: { b: 0.35 } })
  const coord3 = g.node('combine', 9, 0.3, { signature: 'color' })
  const nebula = g.node('simplexNoise', 10, 0.3, { signature: 'color', params: { seed: 14 } })

  // 下方旋臂波通道：armPhase 紧接 swirlAngle，避免长连线穿越星云噪声
  const armPhase = g.node('wgsl.fma', 7, 2.2, { params: { b: 3 } })
  const nebPhase = g.node('product', 11, 1.3, { params: { b: 3.4 } })
  const armSum = g.node('add', 12, 1.6)
  const armSin = g.node('sin', 13, 1.6)
  const armWave = g.node('wgsl.fma', 14, 1.6, { params: { b: 0.5, c: 0.5 } })

  // 顶部径向走廊：炽热吸积环、事件视界遮罩与外缘衰减各占独立水平泳道
  const ringDelta = g.node('subtract', 13, -3.2, { params: { b: 0.165 } })
  const ringAbs = g.node('abs', 14, -3.2)
  const ringDecay = g.node('product', 15, -3.2, { params: { b: -16 } })
  const ringGlow = g.node('wgsl.exp', 16, -3.2)
  const ringBoost = g.node('product', 17, -3.2, { params: { b: 0.92 } })

  const horizonMask = g.node('wgsl.smoothstep', 15, -1.9, { params: { a: 0.06, b: 0.15 } })
  const radialFade = g.node('wgsl.fma', 16, -1.1, { params: { b: -1.15, c: 1.12 } })

  // 合成光强并叠合星云金紫与电光青双色带
  const rawField = g.node('wgsl.mix', 15, 0.3, { params: { c: 0.46 } })
  const maskedField = g.node('product', 16, -0.1)
  const fadedField = g.node('product', 17, -0.4)
  const energySum = g.node('add', 18, -0.8)
  const energy = g.node('wgsl.saturate', 19, -0.8)

  const rampGold = g.node('ramp', 20, -1.1, {
    params: { shadow: '#05040e', mid: '#802bb8', highlight: '#ffd16e', contrast: 1.32 },
  })
  const rampCyan = g.node('ramp', 20, 0.2, {
    params: { shadow: '#050918', mid: '#0b7ea8', highlight: '#85f8ff', contrast: 1.25 },
  })
  const tintFactor = g.node('product', 20, 1.5)
  const finalMix = g.node('mix', 21, 0.2)
  const output = g.node('output', 22, 0.2)

  g.link(uv, centered, 'a', 'uv0')
  g.link(centered, radius, 'a')
  g.link(centered, xy, 'a')
  g.link(xy, angle, 'a', 'y')
  g.link(xy, angle, 'b', 'x')

  g.link(radius, rBias, 'a')
  g.link(rBias, twistBase, 'b')
  g.link(twistBase, twistSpin, 'a')
  g.link(clock, twistSpin, 'b')
  g.link(angle, swirlAngle, 'a')
  g.link(twistSpin, swirlAngle, 'b')

  g.link(radius, rScale, 'a')
  g.link(swirlAngle, cosA, 'a')
  g.link(swirlAngle, sinA, 'a')
  g.link(cosA, sx, 'a')
  g.link(rScale, sx, 'b')
  g.link(sinA, sy, 'a')
  g.link(rScale, sy, 'b')
  g.link(clock, tSlow, 'a')
  g.link(sx, coord3, 'a')
  g.link(sy, coord3, 'b')
  g.link(tSlow, coord3, 'c')
  g.link(coord3, nebula, 'coord')

  g.link(swirlAngle, armPhase, 'a')
  g.link(nebula, nebPhase, 'a')
  g.link(armPhase, armSum, 'a')
  g.link(nebPhase, armSum, 'b')
  g.link(armSum, armSin, 'a')
  g.link(armSin, armWave, 'a')

  g.link(radius, horizonMask, 'c')
  g.link(radius, ringDelta, 'a')
  g.link(ringDelta, ringAbs, 'a')
  g.link(ringAbs, ringDecay, 'a')
  g.link(ringDecay, ringGlow, 'a')
  g.link(radius, radialFade, 'a')

  g.link(nebula, rawField, 'a')
  g.link(armWave, rawField, 'b')
  g.link(rawField, maskedField, 'a')
  g.link(horizonMask, maskedField, 'b')
  g.link(maskedField, fadedField, 'a')
  g.link(radialFade, fadedField, 'b')
  g.link(ringGlow, ringBoost, 'a')
  g.link(fadedField, energySum, 'a')
  g.link(ringBoost, energySum, 'b')
  g.link(energySum, energy, 'a')

  g.link(energy, rampGold, 'factor')
  g.link(energy, rampCyan, 'factor')
  g.link(nebula, tintFactor, 'a')
  g.link(armWave, tintFactor, 'b')
  g.link(rampGold, finalMix, 'a')
  g.link(rampCyan, finalMix, 'b')
  g.link(tintFactor, finalMix, 'factor')
  g.link(finalMix, output, 'surface')

  return g.build()
}

/** 05 量子干涉波：双轨道相干波源实时叠加，呈现莫尔干涉条纹与高能波核。 */
export function quantumRipplesGraph(): Graph {
  const g = new GraphBuilder()

  // 时间位于双轨道中轴直达右侧波相；UV 紧邻距离计算节点放置，消除跨图长线
  const clock = g.node('time', 0, 1.4, { params: { speed: 1.05 } })
  const uv = g.node('uv', 4, 0.7)

  // 波源 1：上方椭圆轨道
  const t1x = g.node('product', 1, -0.6, { params: { b: 0.9 } })
  const t1y = g.node('product', 1, 0.3, { params: { b: 1.15 } })
  const c1x = g.node('cos', 2, -0.6)
  const s1y = g.node('sin', 2, 0.3)
  const x1 = g.node('wgsl.fma', 3, -0.6, { params: { b: 0.24, c: 0.5 } })
  const y1 = g.node('wgsl.fma', 3, 0.3, { params: { b: 0.24, c: 0.5 } })
  const p1 = g.node('combine', 4, -0.2)

  // 波源 2：下方利萨如反向轨道
  const t2x = g.node('wgsl.fma', 1, 2.2, { params: { b: 0.78, c: 1.4 } })
  const t2y = g.node('product', 1, 3.1, { params: { b: -1.05 } })
  const s2x = g.node('sin', 2, 2.2)
  const c2y = g.node('cos', 2, 3.1)
  const x2 = g.node('wgsl.fma', 3, 2.2, { params: { b: 0.26, c: 0.5 } })
  const y2 = g.node('wgsl.fma', 3, 3.1, { params: { b: 0.22, c: 0.5 } })
  const p2 = g.node('combine', 4, 2.65)

  // 双波源距离与行进圆波（时间波相位于中轴下方走廊，UV 位于中轴上方，互不遮挡）
  const d1 = g.node('wgsl.distance', 5, -0.4, { signature: 'uv,uv->scalar' })
  const tWave1 = g.node('product', 5, 1.1, { params: { b: -4.2 } })
  const tWave2 = g.node('product', 5, 1.9, { params: { b: -3.8 } })
  const d2 = g.node('wgsl.distance', 5, 2.8, { signature: 'uv,uv->scalar' })

  const ph1 = g.node('wgsl.fma', 6, 0.2, { params: { b: 36 } })
  const ph2 = g.node('wgsl.fma', 6, 2.2, { params: { b: 36 } })
  const w1 = g.node('sin', 7, 0.2)
  const w2 = g.node('sin', 7, 2.2)

  // 上/下双核指数辉光分列外侧走廊，再在 energy 前汇合
  const d1Neg = g.node('product', 7, -1.2, { params: { b: -13 } })
  const core1 = g.node('wgsl.exp', 8, -1.2)
  const d2Neg = g.node('product', 7, 3.2, { params: { b: -13 } })
  const core2 = g.node('wgsl.exp', 8, 3.2)
  const cores = g.node('add', 11, -1.1)

  // 中间相干叠加通道：|0.5 * (w1 + w2)| ^ 1.35
  const wSum = g.node('add', 8, 0.6)
  const wAvg = g.node('product', 9, 0.6, { params: { b: 0.5 } })
  const wAbs = g.node('abs', 10, 0.6)
  const wCrisp = g.node('wgsl.pow', 11, 0.6, { params: { b: 1.35 } })

  const energyRaw = g.node('wgsl.fma', 12, 0.0, { params: { b: 0.82 } })
  const energy = g.node('wgsl.saturate', 13, 0.0)

  // 下方相位差通道紧接 w1 / w2，不穿越中间叠加线
  const wDiff = g.node('subtract', 8, 1.8)
  const mixRaw = g.node('wgsl.fma', 12, 1.8, { params: { b: 0.35, c: 0.5 } })
  const mixFactor = g.node('wgsl.saturate', 14, 1.8)

  const rampCyan = g.node('ramp', 14, -0.9, {
    params: { shadow: '#050b1a', mid: '#1273f5', highlight: '#85fbff', contrast: 1.24 },
  })
  const rampMagenta = g.node('ramp', 14, 0.4, {
    params: { shadow: '#0c061d', mid: '#9e2ce6', highlight: '#ff9fe7', contrast: 1.24 },
  })
  const finalMix = g.node('mix', 15, 0.4)
  const output = g.node('output', 16, 0.4)

  g.link(clock, t1x, 'a')
  g.link(clock, t1y, 'a')
  g.link(t1x, c1x, 'a')
  g.link(t1y, s1y, 'a')
  g.link(c1x, x1, 'a')
  g.link(s1y, y1, 'a')
  g.link(x1, p1, 'a')
  g.link(y1, p1, 'b')

  g.link(clock, t2x, 'a')
  g.link(clock, t2y, 'a')
  g.link(t2x, s2x, 'a')
  g.link(t2y, c2y, 'a')
  g.link(s2x, x2, 'a')
  g.link(c2y, y2, 'a')
  g.link(x2, p2, 'a')
  g.link(y2, p2, 'b')

  g.link(uv, d1, 'a', 'uv0')
  g.link(p1, d1, 'b')
  g.link(uv, d2, 'a', 'uv0')
  g.link(p2, d2, 'b')
  g.link(clock, tWave1, 'a')
  g.link(clock, tWave2, 'a')
  g.link(d1, ph1, 'a')
  g.link(tWave1, ph1, 'c')
  g.link(d2, ph2, 'a')
  g.link(tWave2, ph2, 'c')
  g.link(ph1, w1, 'a')
  g.link(ph2, w2, 'a')

  g.link(w1, wSum, 'a')
  g.link(w2, wSum, 'b')
  g.link(wSum, wAvg, 'a')
  g.link(wAvg, wAbs, 'a')
  g.link(wAbs, wCrisp, 'a')

  g.link(d1, d1Neg, 'a')
  g.link(d2, d2Neg, 'a')
  g.link(d1Neg, core1, 'a')
  g.link(d2Neg, core2, 'a')
  g.link(core1, cores, 'a')
  g.link(core2, cores, 'b')
  g.link(cores, energyRaw, 'a')
  g.link(wCrisp, energyRaw, 'c')
  g.link(energyRaw, energy, 'a')

  g.link(w1, wDiff, 'a')
  g.link(w2, wDiff, 'b')
  g.link(wDiff, mixRaw, 'a')
  g.link(mixRaw, mixFactor, 'a')

  g.link(energy, rampCyan, 'factor')
  g.link(energy, rampMagenta, 'factor')
  g.link(rampCyan, finalMix, 'a')
  g.link(rampMagenta, finalMix, 'b')
  g.link(mixFactor, finalMix, 'factor')
  g.link(finalMix, output, 'surface')

  return g.build()
}

/** 07 霓虹万花筒：八重极坐标镜像折叠 + 激光共振细线 + 流动霓虹光谱。 */
export function cyberKaleidoscopeGraph(): Graph {
  const g = new GraphBuilder()

  // 左侧输入：半径居顶部走廊，时间居中，角度与八重折叠流水线居底行
  const uv = g.node('uv', 0, 2.0)
  const centered = g.node('subtract', 1, 2.0, { signature: 'uv', params: { b: [0.5, 0.5] } })
  const radius = g.node('wgsl.length', 2, -2.5, { signature: 'uv->scalar' })
  const clock = g.node('time', 2, -0.1, { params: { speed: 0.72 } })
  const xy = g.node('split', 2, 2.0)
  const angle = g.node('wgsl.atan2', 3, 2.0)

  // 八重无缝对称折叠（底行水平流水线，到第 8 列与三路径向相位同列汇合）
  const normAngle = g.node('wgsl.fma', 4, 2.0, { params: { b: 1.2732395, c: 4 } })
  const spinShift = g.node('product', 4, 1.0, { params: { b: 0.16 } })
  const sectorRaw = g.node('add', 5, 2.0)
  const sector = g.node('fract', 6, 2.0)
  const foldSigned = g.node('wgsl.fma', 7, 2.0, { params: { b: 2, c: -1 } })
  const fold = g.node('abs', 8, 2.0)

  // 三路时间偏置略低于对应径向相位，radius 从上方直入 a 口，零遮挡零交叉
  const tPetal = g.node('product', 7, -1.6, { params: { b: -2.4 } })
  const rPetal = g.node('wgsl.fma', 8, -2.4, { params: { b: 14 } })
  const petalIn = g.node('wgsl.fma', 9, -2.2, { params: { b: 3.14159 } })
  const petalSin = g.node('sin', 10, -2.2)
  const petals = g.node('abs', 11, -2.2)

  const tRing = g.node('product', 7, -0.3, { params: { b: -3.6 } })
  const rRing = g.node('wgsl.fma', 8, -1.1, { params: { b: 22 } })
  const ringIn = g.node('wgsl.fma', 9, -1.0, { params: { b: 4.5 } })
  const ringSin = g.node('sin', 10, -1.0)
  const rings = g.node('abs', 11, -1.0)

  const resonanceDiff = g.node('subtract', 12, -1.6)
  const resonanceAbs = g.node('abs', 13, -1.6)
  const denom = g.node('add', 14, -1.6, { params: { b: 0.058 } })
  const laserRaw = g.node('divide', 15, -1.6, { params: { a: 0.088 } })
  const laser = g.node('wgsl.saturate', 16, -1.6)

  // 下方余弦全彩霓虹光谱流水线
  const tHue = g.node('product', 7, 0.9, { params: { b: -0.35 } })
  const rHue = g.node('wgsl.fma', 8, 0.2, { params: { b: 1.45 } })
  const hueScalar = g.node('wgsl.fma', 9, 0.6, { params: { b: 0.42 } })
  const hueVec = g.node('wgsl.fma', 10, 0.6, {
    signature: 'color',
    params: { b: [6.283, 6.283, 6.283], c: [0.0, 2.094, 4.189] },
  })
  const hueCos = g.node('cos', 11, 0.6, { signature: 'color' })
  const palette = g.node('wgsl.fma', 12, 0.6, {
    signature: 'color',
    params: { b: [0.46, 0.46, 0.46], c: [0.54, 0.54, 0.54] },
  })

  const finalColor = g.node('product', 17, -0.5, { signature: 'color' })
  const output = g.node('output', 18, -0.5)

  g.link(uv, centered, 'a', 'uv0')
  g.link(centered, radius, 'a')
  g.link(centered, xy, 'a')
  g.link(xy, angle, 'a', 'y')
  g.link(xy, angle, 'b', 'x')

  g.link(angle, normAngle, 'a')
  g.link(clock, spinShift, 'a')
  g.link(normAngle, sectorRaw, 'a')
  g.link(spinShift, sectorRaw, 'b')
  g.link(sectorRaw, sector, 'a')
  g.link(sector, foldSigned, 'a')
  g.link(foldSigned, fold, 'a')

  g.link(clock, tPetal, 'a')
  g.link(radius, rPetal, 'a')
  g.link(tPetal, rPetal, 'c')
  g.link(fold, petalIn, 'a')
  g.link(rPetal, petalIn, 'c')
  g.link(petalIn, petalSin, 'a')
  g.link(petalSin, petals, 'a')

  g.link(clock, tRing, 'a')
  g.link(radius, rRing, 'a')
  g.link(tRing, rRing, 'c')
  g.link(fold, ringIn, 'a')
  g.link(rRing, ringIn, 'c')
  g.link(ringIn, ringSin, 'a')
  g.link(ringSin, rings, 'a')

  g.link(petals, resonanceDiff, 'a')
  g.link(rings, resonanceDiff, 'b')
  g.link(resonanceDiff, resonanceAbs, 'a')
  g.link(resonanceAbs, denom, 'a')
  g.link(denom, laserRaw, 'b')
  g.link(laserRaw, laser, 'a')

  g.link(clock, tHue, 'a')
  g.link(radius, rHue, 'a')
  g.link(tHue, rHue, 'c')
  g.link(fold, hueScalar, 'a')
  g.link(rHue, hueScalar, 'c')
  g.link(hueScalar, hueVec, 'a')
  g.link(hueVec, hueCos, 'a')
  g.link(hueCos, palette, 'a')

  g.link(palette, finalColor, 'a')
  g.link(laser, finalColor, 'b')
  g.link(finalColor, output, 'surface')

  return g.build()
}

/** 08 等离子反应堆：3D 电弧湍流扭曲的能量约束环、脉动核心与谐波冲击波。 */
export function plasmaReactorGraph(): Graph {
  const g = new GraphBuilder()

  // 左侧输入与电弧扰动：半径走顶部走廊，电弧噪声居底行直达放电混色
  const uv = g.node('uv', 0, 0.4)
  const centered = g.node('subtract', 1, 0.4, { signature: 'uv', params: { b: [0.5, 0.5] } })
  const radius = g.node('wgsl.length', 2, -2.1, { signature: 'uv->scalar' })
  const scaled = g.node('product', 2, 1.3, { signature: 'uv', params: { b: [7.2, 7.2] } })
  const xy = g.node('split', 3, 1.3)
  const clock = g.node('time', 3, -0.5, { params: { speed: 1.0 } })

  const coord3 = g.node('combine', 4, 1.6, { signature: 'color' })
  const arcNoise = g.node('simplexNoise', 5, 2.5, { signature: 'color', params: { seed: 8 } })
  const jitter = g.node('wgsl.fma', 6, 1.7, { params: { b: 0.16, c: -0.08 } })
  const distR = g.node('add', 7, -0.4)

  // 顶部走廊：外圈衰减紧邻冲击波汇合点
  const outerAttenIn = g.node('product', 11, -2.3, { params: { b: -3.2 } })
  const outerAtten = g.node('wgsl.exp', 12, -2.3)

  // 泳道 1（上）：外圈谐波脉冲（tShock 与 distR 同列，直入第 8 列 shockPhase）
  const tShock = g.node('product', 7, -1.4, { params: { b: -5.5 } })
  const shockPhase = g.node('wgsl.fma', 8, -1.3, { params: { b: 36 } })
  const shockSin = g.node('sin', 9, -1.3)
  const shockNorm = g.node('wgsl.fma', 10, -1.3, { params: { b: 0.5, c: 0.5 } })
  const shockClamped = g.node('wgsl.saturate', 11, -1.3)
  const shockSharp = g.node('wgsl.pow', 12, -1.3, { params: { b: 3.5 } })
  const shock = g.node('product', 13, -1.3)

  // 泳道 2（中）：电弧日冕约束环
  const ringDelta = g.node('subtract', 8, -0.3, { params: { b: 0.27 } })
  const ringAbs = g.node('abs', 9, -0.3)
  const ringDenom = g.node('add', 10, -0.3, { params: { b: 0.03 } })
  const corona = g.node('divide', 11, -0.3, { params: { a: 0.044 } })

  // 泳道 3（下）：脉动反应核 + 心率调制（居于 arcNoise 底部走廊之上）
  const coreExpIn = g.node('product', 8, 0.6, { params: { b: -8.5 } })
  const coreBase = g.node('wgsl.exp', 9, 0.6)
  const tBeat = g.node('product', 8, 1.4, { params: { b: 5.2 } })
  const beatSin = g.node('sin', 9, 1.4)
  const beatAmp = g.node('wgsl.fma', 10, 1.4, { params: { b: 0.16, c: 0.86 } })
  const core = g.node('product', 11, 0.8)

  // 合成总亮度并混合电蓝与紫红放电色带（两色带与混合因子同列对齐，arcNoise 走底廊直达）
  const sum1 = g.node('add', 12, 0.2)
  const sum2 = g.node('wgsl.fma', 14, -0.3, { params: { b: 0.65 } })
  const intensity = g.node('wgsl.saturate', 15, -0.3)

  const rampArc = g.node('ramp', 16, -0.9, {
    params: { shadow: '#040713', mid: '#1978ff', highlight: '#ebfeff', contrast: 1.18 },
  })
  const rampDischarge = g.node('ramp', 16, 0.4, {
    params: { shadow: '#090416', mid: '#c026d3', highlight: '#ffd4a3', contrast: 1.24 },
  })
  const dischargeMix = g.node('wgsl.smoothstep', 16, 2.5, { params: { a: 0.35, b: 0.88 } })
  const finalMix = g.node('mix', 17, 0.4)
  const output = g.node('output', 18, 0.4)

  g.link(uv, centered, 'a', 'uv0')
  g.link(centered, radius, 'a')
  g.link(centered, scaled, 'a')
  g.link(scaled, xy, 'a')
  g.link(xy, coord3, 'a', 'x')
  g.link(xy, coord3, 'b', 'y')
  g.link(clock, coord3, 'c')
  g.link(coord3, arcNoise, 'coord')
  g.link(arcNoise, jitter, 'a')
  g.link(radius, distR, 'a')
  g.link(jitter, distR, 'b')

  g.link(distR, ringDelta, 'a')
  g.link(ringDelta, ringAbs, 'a')
  g.link(ringAbs, ringDenom, 'a')
  g.link(ringDenom, corona, 'b')

  g.link(distR, coreExpIn, 'a')
  g.link(coreExpIn, coreBase, 'a')
  g.link(clock, tBeat, 'a')
  g.link(tBeat, beatSin, 'a')
  g.link(beatSin, beatAmp, 'a')
  g.link(coreBase, core, 'a')
  g.link(beatAmp, core, 'b')

  g.link(clock, tShock, 'a')
  g.link(distR, shockPhase, 'a')
  g.link(tShock, shockPhase, 'c')
  g.link(shockPhase, shockSin, 'a')
  g.link(shockSin, shockNorm, 'a')
  g.link(shockNorm, shockClamped, 'a')
  g.link(shockClamped, shockSharp, 'a')
  g.link(radius, outerAttenIn, 'a')
  g.link(outerAttenIn, outerAtten, 'a')
  g.link(shockSharp, shock, 'a')
  g.link(outerAtten, shock, 'b')

  g.link(corona, sum1, 'a')
  g.link(core, sum1, 'b')
  g.link(shock, sum2, 'a')
  g.link(sum1, sum2, 'c')
  g.link(sum2, intensity, 'a')

  g.link(intensity, rampArc, 'factor')
  g.link(intensity, rampDischarge, 'factor')
  g.link(arcNoise, dischargeMix, 'c')
  g.link(rampArc, finalMix, 'a')
  g.link(rampDischarge, finalMix, 'b')
  g.link(dischargeMix, finalMix, 'factor')
  g.link(finalMix, output, 'surface')

  return g.build()
}
