/**
 * 星座星河（Starry Galaxy）高性能实时动态 WebGPU 渲染引擎。
 *
 * 纯净极简三通道架构（无背景星云雾效，直接叠加在 `#080b11` 硬件清屏黑曜石夜空之上）：
 * 1. 硬件多实例顶点驱动星尘（GPU Instanced Stardust）：深空视差微星与沿「输入 -> 输出」流向漂移的微晶星砂全部在顶点着色器内完成推进，
 *    仅在节点图拓扑变更时上传一次实例缓冲，动画与平移缩放期间 CPU 零更新、片元仅 3 条指令；
 * 2. 硬件多实例恒定常态低强度几何星轨与按拓扑阶段从输入向输出递进滑行的极简流光彗星（悬停/选中不改变星轨状态）；
 * 3. 硬件多实例解析光学衍射恒星与极简低强度单层呼吸微环（脏标记几何缓冲缓存）。
 */

import { attribute, float, positionGeometry, uniform, varying, wgslFn } from 'three/tsl'
import {
  AdditiveBlending,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  StaticDrawUsage,
  Vector2,
  Vector4,
  type CanvasTarget,
  type Node,
} from 'three/webgpu'
import type { GPUContext } from '../../gpu'
import {
  STAR_PALETTE,
  computeStarZoomScale,
  type GalaxyField,
} from './galaxyField'

const INITIAL_STAR_CAP = 256
const INITIAL_LINE_CAP = 512
/** 适度收敛深空星尘与星座微晶流沙实例数量，在保持层次感的同时削减约 44% 加法混合过绘开销。 */
const BG_DUST_COUNT = 420
const MAX_FLOW_SPARKS = 120
const MAX_DUST_CAP = BG_DUST_COUNT + MAX_FLOW_SPARKS
const METEOR_SLOT_COUNT = 7
/** 三维深空视锥无缝平铺基准缩放（略低于 GALAXY_MIN_ZOOM = 0.04，确保任意缩放下周期边界恒在屏幕外）。 */
const BG_TILE_MIN_ZOOM = 0.036

function parseHexLinear(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '')
  const v = Number.parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16)
  if (!Number.isFinite(v)) return [0.12, 0.68, 1.0]
  const toLin = (byte: number) => Math.pow(byte / 255, 2.2)
  return [toLin((v >> 16) & 255), toLin((v >> 8) & 255), toLin(v & 255)]
}

const PALETTE_GLOW: readonly (readonly [number, number, number])[] = STAR_PALETTE.map(p =>
  parseHexLinear(p.glow),
)
const PALETTE_TINT: readonly (readonly [number, number, number])[] = STAR_PALETTE.map(p =>
  parseHexLinear(p.tint),
)

// ── Pass 1: 动态三维透视深空星空（分层三维星流巡航 + 双谐波星光呼吸闪烁 + 微十字星芒）与立体微晶流沙 ──

const wgslDustVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    dustPos: vec4<f32>,
    dustCfg: vec4<f32>,
    dustExtra: vec4<f32>,
    dustMotion: vec4<f32>,
    resPx: vec2<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let rw = max(resPx.x, 1.0);
    let rh = max(resPx.y, 1.0);
    let cx = rw * 0.5;
    let cy = rh * 0.5;
    let z = max(viewVec.z, 0.005);

    var sx = 0.0;
    var sy = 0.0;
    var rad = 2.0;

    if (dustCfg.x < 0.5) {
      // 三维针孔透视动态星空：非公度双谐波有界随机范围漫游（围绕各自三维锚点向任意方向自然游弋，零单向累积漂移，且严格保持任意锚点径向缩放零侧移）
      let alpha = dustPos.z;
      let sCur = z / (1.0 + alpha * z);
      let sMin = 0.036 / (1.0 + alpha * 0.036);
      let rho = sCur / sMin;

      let padW = rw + 72.0;
      let padH = rh + 72.0;

      let wf = dustMotion.z;
      let p0 = dustCfg.y;
      let p1 = dustPos.x * 19.17 + dustPos.y * 31.73;
      let rawX = 0.64 * sin(timeSec * wf + p0) + 0.36 * cos(timeSec * (wf * 1.618034) + p1);
      let rawY = 0.64 * cos(timeSec * (wf * 1.27202) + p1 * 0.79) + 0.36 * sin(timeSec * (wf * 2.05817) - p0 * 1.31);
      let ca = cos(p1);
      let sa = sin(p1);
      let localWx = rawX * dustMotion.x;
      let localWy = rawY * dustMotion.y;
      let driftWx = localWx * ca - localWy * sa;
      let driftWy = localWx * sa + localWy * ca;

      let camShiftU = ((viewVec.x - cx) / z + driftWx) * (sMin / padW);
      let camShiftV = ((viewVec.y - cy) / z + driftWy) * (sMin / padH);

      let wrappedU = fract(dustPos.x + camShiftU) - 0.5;
      let wrappedV = fract(dustPos.y + camShiftV) - 0.5;

      sx = cx + wrappedU * (padW * rho);
      sy = cy + wrappedV * (padH * rho);

      let emergeVis = smoothstep(dustCfg.w, dustCfg.w + 0.38, rho);
      let relApproach = clamp(rho / max(dustExtra.y, 0.1), 0.54, 1.82);
      let slowW = 0.5 + 0.5 * sin(timeSec * dustCfg.z + dustCfg.y);
      let fastW = 0.5 + 0.5 * sin(timeSec * (dustCfg.z * 2.31 + 1.1) - dustCfg.y * 1.61);
      let glint = pow(slowW * fastW, 2.1);
      rad = dustPos.w * pow(relApproach, 0.38) * (0.88 + 0.34 * glint);

      if (
        emergeVis <= 0.002 ||
        sx + rad < -2.0 ||
        sx - rad > rw + 2.0 ||
        sy + rad < -2.0 ||
        sy - rad > rh + 2.0
      ) {
        return vec3<f32>(-9999.0, -9999.0, -1.5);
      }
    } else {
      // 星座立体包络漂移微晶星砂：赋予围绕 Z = 0 星座平面的真实微立体厚度 (sparkAlpha)
      let sparkAlpha = dustCfg.x - 2.0;
      let ph = fract(timeSec * dustExtra.y + dustCfg.y);
      let wx = dustPos.x + dustPos.z * (ph - 0.35);
      let wy = dustPos.y + dustPos.w * (ph - 0.35);
      let fgSx = wx * z + viewVec.x;
      let fgSy = wy * z + viewVec.y;
      let invDepth = 1.0 / max(0.38, 1.0 + sparkAlpha * z);
      sx = cx + (fgSx - cx) * invDepth;
      sy = cy + (fgSy - cy) * invDepth;
      rad = dustCfg.z * clamp(viewVec.w * pow(invDepth, 0.35), 0.55, 1.35);

      if (
        sx + rad < -2.0 ||
        sx - rad > rw + 2.0 ||
        sy + rad < -2.0 ||
        sy - rad > rh + 2.0
      ) {
        return vec3<f32>(-9999.0, -9999.0, -1.5);
      }
    }

    let camY = rh - sy;
    return vec3<f32>(sx + quadPos.x * rad, camY + quadPos.y * rad, -1.5);
  }`,
)

const wgslDustVertLocal = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    dustCfg: vec4<f32>,
    dustMotion: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    var crossAmp = 0.22;
    if (dustCfg.x < 0.5) {
      let slowW = 0.5 + 0.5 * sin(timeSec * dustCfg.z + dustCfg.y);
      let fastW = 0.5 + 0.5 * sin(timeSec * (dustCfg.z * 2.31 + 1.1) - dustCfg.y * 1.61);
      let glint = pow(slowW * fastW, 2.1);
      crossAmp = dustMotion.w * (0.28 + 0.72 * glint);
    }
    return vec3<f32>(quadPos.x, quadPos.y, crossAmp);
  }`,
)

const wgslDustVertCol = wgslFn<Record<string, Node>>(
  `fn (
    dustPos: vec4<f32>,
    dustCfg: vec4<f32>,
    dustExtra: vec4<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let amp = dustExtra.x;
    let twinkleDepth = dustExtra.z;
    let cTemp = dustExtra.w;
    let tintCold = mix(vec3<f32>(0.18, 0.58, 1.0), vec3<f32>(0.78, 0.88, 1.0), clamp(cTemp * 2.1, 0.0, 1.0));
    let tintMid = mix(tintCold, vec3<f32>(0.64, 0.52, 1.0), clamp((cTemp - 0.38) * 2.4, 0.0, 0.75));
    let tint = mix(tintMid, vec3<f32>(1.0, 0.82, 0.54), clamp((cTemp - 0.72) * 3.2, 0.0, 0.85));

    if (dustCfg.x < 0.5) {
      let z = max(viewVec.z, 0.005);
      let alpha = dustPos.z;
      let sCur = z / (1.0 + alpha * z);
      let sMin = 0.036 / (1.0 + alpha * 0.036);
      let rho = sCur / sMin;
      let emergeVis = smoothstep(dustCfg.w, dustCfg.w + 0.38, rho);
      let relApproach = clamp(rho / max(dustExtra.y, 0.1), 0.54, 1.82);
      let depthFlux = emergeVis * pow(relApproach, 0.62);

      let slowW = 0.5 + 0.5 * sin(timeSec * dustCfg.z + dustCfg.y);
      let fastW = 0.5 + 0.5 * sin(timeSec * (dustCfg.z * 2.31 + 1.1) - dustCfg.y * 1.61);
      let glint = pow(slowW * fastW, 2.1);
      let waveMix = 0.55 * slowW + 0.45 * fastW;
      let twinkle = (1.0 - twinkleDepth * 0.84) + twinkleDepth * waveMix + glint * (0.58 + twinkleDepth * 0.72);
      let liveTint = mix(tint, vec3<f32>(0.93, 0.98, 1.0), glint * 0.42);
      return liveTint * (twinkle * amp * depthFlux);
    }
    let ph = fract(timeSec * dustExtra.y + dustCfg.y);
    let lifeFade = 1.0 - abs(ph * 2.0 - 1.0);
    let shimmer = (1.0 - twinkleDepth) + twinkleDepth * (0.5 + 0.5 * sin(timeSec * dustCfg.w + dustCfg.y * 1.7));
    return tint * (lifeFade * shimmer * amp);
  }`,
)

const wgslDustFrag = wgslFn<Record<string, Node>>(
  `fn (
    localInfo: vec3<f32>,
    dustCol: vec3<f32>
  ) -> vec3<f32> {
    let uv = localInfo.xy;
    let r2 = dot(uv, uv);
    if (r2 >= 1.0) {
      return vec3<f32>(0.0);
    }
    let edge = 1.0 - r2;
    let core = exp(-r2 * 5.6) * 1.14 + edge * edge * 0.26;
    var cross = 0.0;
    if (localInfo.z > 0.015) {
      let ax = abs(uv.x);
      let ay = abs(uv.y);
      cross = (exp(-ay * 14.5) * exp(-ax * 2.35) + exp(-ax * 14.5) * exp(-ay * 2.35)) * localInfo.z;
    }
    return dustCol * ((core + cross * 0.72) * edge);
  }`,
)

// ── Pass 2: 极简三维深空微流星（全 GPU 周期哈希驱动，零每帧 CPU 开销，共享三维透视深度相机） ──

const wgslMeteorVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    meteorCfg: vec4<f32>,
    resPx: vec2<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let totalT = timeSec + meteorCfg.x * 19.37;
    let cycleIdx = floor(totalT / meteorCfg.y);
    let localT = totalT - cycleIdx * meteorCfg.y;
    if (localT < 0.0 || localT >= meteorCfg.z) {
      return vec3<f32>(-9999.0, -9999.0, -1.35);
    }
    let life = clamp(localT / max(meteorCfg.z, 0.01), 0.0, 1.0);

    let p3 = fract(vec3<f32>(
      cycleIdx * 0.1031 + meteorCfg.x * 0.3183,
      meteorCfg.x * 0.1030 + cycleIdx * 0.1731,
      (cycleIdx + meteorCfg.x * 3.17) * 0.0973
    ));
    let p3Swiz = vec3<f32>(p3.y, p3.z, p3.x);
    let d = dot(p3, p3Swiz + vec3<f32>(33.33, 33.33, 33.33));
    let q = p3 + vec3<f32>(d, d, d);
    let h1 = fract((q.x + q.y) * q.z);
    let h2 = fract((q.x + q.z) * q.y);
    let h3 = fract((q.y + q.z) * q.x);

    let rw = max(resPx.x, 1.0);
    let rh = max(resPx.y, 1.0);
    let cx = rw * 0.5;
    let cy = rh * 0.5;
    let z = max(viewVec.z, 0.005);

    let alpha = meteorCfg.w;
    let sCur = z / (1.0 + alpha * z);
    let sMin = 0.036 / (1.0 + alpha * 0.036);
    let rho = sCur / sMin;

    let padW = rw + 140.0;
    let padH = rh + 140.0;
    let camShiftU = ((viewVec.x - cx) / z) * (sMin / padW);
    let camShiftV = ((viewVec.y - cy) / z) * (sMin / padH);

    let ang = h3 * 6.2831853;
    let dirScreen = vec2<f32>(cos(ang), sin(ang));

    let travelWorld = (185.0 + h1 * 155.0) / sMin;
    let travelEase = 1.0 - pow(1.0 - life, 1.45);
    let startU = fract(h1 * 0.73 + h3 * 0.27);
    let startV = fract(h2 * 0.81 + h1 * 0.19);

    let originSx = cx + (fract(startU + camShiftU) - 0.5) * (padW * rho);
    let originSy = cy + (fract(startV + camShiftV) - 0.5) * (padH * rho);
    let headScreen = vec2<f32>(originSx, originSy) + dirScreen * (travelWorld * sCur * travelEase);

    let env = sin(life * 3.14159265);
    let tailPx = (44.0 + h2 * 36.0) * clamp(pow(rho * 0.62, 0.35), 0.72, 1.38) * (0.35 + 0.65 * env);
    let halfW = 2.5;

    let headCam = vec2<f32>(headScreen.x, rh - headScreen.y);
    let dirCam = vec2<f32>(dirScreen.x, -dirScreen.y);
    let perpCam = vec2<f32>(-dirCam.y, dirCam.x);

    let uAlong = quadPos.x * 0.5 + 0.5;
    let posCam = headCam - dirCam * ((1.0 - uAlong) * tailPx) + perpCam * (quadPos.y * halfW);
    return vec3<f32>(posCam.x, posCam.y, -1.35);
  }`,
)

const wgslMeteorVertCoord = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    meteorCfg: vec4<f32>,
    timeSec: f32
  ) -> vec4<f32> {
    let totalT = timeSec + meteorCfg.x * 19.37;
    let cycleIdx = floor(totalT / meteorCfg.y);
    let localT = totalT - cycleIdx * meteorCfg.y;
    let life = clamp(localT / max(meteorCfg.z, 0.01), 0.0, 1.0);
    let isLive = select(0.0, 1.0, localT >= 0.0 && localT < meteorCfg.z);
    let uAlong = quadPos.x * 0.5 + 0.5;
    let vPx = quadPos.y * 2.5;
    return vec4<f32>(uAlong, vPx, life, isLive);
  }`,
)

const wgslMeteorFrag = wgslFn<Record<string, Node>>(
  `fn (mCoord: vec4<f32>) -> vec3<f32> {
    if (mCoord.w < 0.5) {
      return vec3<f32>(0.0);
    }
    let u = mCoord.x;
    let vPx = mCoord.y;
    let life = mCoord.z;

    let env = sin(life * 3.14159265);
    let headSoft = smoothstep(1.0, 0.91, u);
    let tailCurve = pow(clamp(u, 0.0, 1.0), 2.75);
    let crossCore = exp(-(vPx * vPx) / 0.38);
    let crossHalo = exp(-abs(vPx) / 1.15) * 0.18;

    let headSpark = exp(-pow((u - 0.91) / 0.055, 2.0)) * exp(-(vPx * vPx) / 0.55) * 0.55;
    let tint = mix(vec3<f32>(0.22, 0.66, 1.0), vec3<f32>(0.94, 0.99, 1.0), pow(u, 1.8));
    let intensity = ((tailCurve * headSoft) * (crossCore + crossHalo) + headSpark) * env * 0.28;
    return tint * intensity;
  }`,
)

// ── Pass 3: GPU 多实例恒定常态低强度星轨与单向（输入 -> 输出）极简流光彗星 ──

const wgslLineVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    endpoints: vec4<f32>,
    lineCfg: vec4<f32>,
    resPx: vec2<f32>
  ) -> vec3<f32> {
    let p1 = vec2<f32>(endpoints.x, resPx.y - endpoints.y);
    let p2 = vec2<f32>(endpoints.z, resPx.y - endpoints.w);
    let delta = p2 - p1;
    let segLen = max(length(delta), 0.001);
    let dir = delta / segLen;
    let perp = vec2<f32>(-dir.y, dir.x);

    let lineScale = lineCfg.y;
    let pad = 2.5 * lineScale;
    let halfW = 5.5 * lineScale;
    let t01 = quadPos.x * 0.5 + 0.5;
    let uExt = mix(-pad / segLen, 1.0 + pad / segLen, t01);
    let worldXY = p1 + dir * (uExt * segLen) + perp * (quadPos.y * halfW);
    return vec3<f32>(worldXY.x, worldXY.y, -1.0);
  }`,
)

const wgslLineVertCoord = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    endpoints: vec4<f32>,
    lineCfg: vec4<f32>,
    resPx: vec2<f32>
  ) -> vec4<f32> {
    let p1 = vec2<f32>(endpoints.x, resPx.y - endpoints.y);
    let p2 = vec2<f32>(endpoints.z, resPx.y - endpoints.w);
    let segLen = max(length(p2 - p1), 0.001);
    let lineScale = lineCfg.y;
    let pad = 2.5 * lineScale;
    let halfW = 5.5 * lineScale;
    let t01 = quadPos.x * 0.5 + 0.5;
    let uExt = mix(-pad / segLen, 1.0 + pad / segLen, t01);
    return vec4<f32>(uExt, quadPos.y * halfW, segLen, lineScale);
  }`,
)

const wgslLineFrag = wgslFn<Record<string, Node>>(
  `fn (
    coordVec: vec4<f32>,
    colA: vec4<f32>,
    colB: vec4<f32>,
    lineCfg: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let u = coordVec.x;
    let vPx = coordVec.y;
    let segLen = coordVec.z;
    let lineScale = max(coordVec.w, 0.35);
    let fromStage = lineCfg.x;
    let jitter = lineCfg.z;

    if (u < 0.0 || u > 1.0) {
      return vec3<f32>(0.0);
    }

    let endSoft = smoothstep(0.0, 0.055, u) * smoothstep(1.0, 0.945, u);
    let baseGrad = mix(colA.xyz, colB.xyz, u);
    let trailTint = mix(baseGrad, vec3<f32>(0.24, 0.62, 0.86), 0.2);

    // 1. 恒定常态低强度精密直线星轨（不受悬停或选中影响，始终保持原样）
    let coreSigma = 0.62 * lineScale;
    let core = exp(-(vPx * vPx) / (coreSigma * coreSigma));
    let softAura = exp(-abs(vPx) / (1.7 * lineScale));
    var energy = trailTint * (core * 0.075 + softAura * 0.013) * endSoft;

    // 2. 简约单向流光彗星：纤细流针沿 u: 0 -> 1（输入 -> 输出）按拓扑阶段依次推进
    if (segLen > 7.0 * lineScale) {
      let flowRate = 0.21;
      let cycle = fract(timeSec * flowRate - fromStage * 0.54 - jitter);
      let uHead = cycle * 1.38 - 0.14;
      let tailPx = clamp(segLen * 0.32, 9.0 * lineScale, 24.0 * lineScale);
      let behindPx = (uHead - u) * segLen;

      if (behindPx >= -1.5 * lineScale && behindPx <= tailPx) {
        let headFront = smoothstep(-1.5 * lineScale, 0.35 * lineScale, behindPx);
        let tailNorm = clamp(max(behindPx, 0.0) / tailPx, 0.0, 1.0);
        let tailFade = exp(-tailNorm * 2.7) * (1.0 - tailNorm);
        let needleSigma = 0.76 * lineScale;
        let cross = exp(-(vPx * vPx) / (needleSigma * needleSigma));
        let transitEase = sin(u * 3.14159265);

        let cometTint = mix(trailTint, vec3<f32>(0.8, 0.95, 1.0), 0.55);
        let cometAmp = 0.21 * transitEase;
        energy = energy + cometTint * (headFront * tailFade * cross * cometAmp);
      }
    }

    return energy;
  }`,
)

// ── Pass 4: GPU 多实例解析光学衍射恒星（零噪声采样，纯解析光斑 + 极简低强度单层微环） ──

const wgslStarVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    starGeom: vec4<f32>,
    resPx: vec2<f32>
  ) -> vec3<f32> {
    let sx = starGeom.x;
    let sy = resPx.y - starGeom.y;
    let rad = starGeom.z;
    return vec3<f32>(sx + quadPos.x * rad, sy + quadPos.y * rad, -0.5);
  }`,
)

const wgslStarVertLocal = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    starGeom: vec4<f32>
  ) -> vec4<f32> {
    return vec4<f32>(quadPos.x, -quadPos.y, starGeom.z, starGeom.w);
  }`,
)

const wgslStarFrag = wgslFn<Record<string, Node>>(
  `fn (
    starLocal: vec4<f32>,
    glowCol: vec4<f32>,
    tintCol: vec4<f32>,
    starState: vec4<f32>,
    starAnim: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let nxy = starLocal.xy;
    let r2 = dot(nxy, nxy);
    if (r2 >= 1.0) {
      return vec3<f32>(0.0);
    }
    let r = sqrt(r2);
    let quadRadPx = max(starLocal.z, 1.0);
    let clearancePx = starLocal.w;

    let magnitude = starState.x;
    let roleCode = starState.y;
    let interact = starState.z;
    let phase = starState.w;

    let twinkleSpeed = starAnim.x;
    let starScale = max(starAnim.y, 0.35);

    let isMajor = select(0.0, 1.0, magnitude < 0.5 || roleCode > 0.5);
    let edgeWin = 1.0 - r;
    let smoothWin = edgeWin * edgeWin * (3.0 - 2.0 * edgeWin);
    let breathe = 0.91 + 0.09 * sin(timeSec * twinkleSpeed * 1.5 + phase);

    var col = vec3<f32>(0.0);

    // 1. 光学核心区（无外围背景星云气晕，纯净深空对比）
    let snxy = nxy * 1.52;
    let sr2 = dot(snxy, snxy);
    let sr = sqrt(sr2);

    if (sr < 1.0) {
      let sWin = pow(1.0 - sr, 1.75);
      let sax = abs(snxy.x);
      let say = abs(snxy.y);
      let theta = atan2(snxy.y, snxy.x);

      let coreSigma = mix(0.025, 0.03, isMajor);
      let core = exp(-sr2 / (2.0 * coreSigma * coreSigma)) * breathe;

      let astroidDist = pow(sqrt(max(sax, 0.0)) + sqrt(max(say, 0.0)), 2.0);
      let diamond = exp(-astroidDist / mix(0.1, 0.125, isMajor)) * sWin * breathe;

      let rayMod = 0.84 + 0.18 * sin(theta * 8.0 + timeSec * 1.6 + phase) * cos(theta * 13.0 - timeSec * 1.2);
      let haloNorm = sr / mix(0.1, 0.128, isMajor);
      let corona = (mix(0.15, 0.24, isMajor) / pow(1.0 + haloNorm * haloNorm, 2.25)) * rayMod * sWin;

      let airyBase = mix(0.26, 0.23, isMajor);
      var airyChromatic = vec3<f32>(0.0);
      if (abs(sr - airyBase) < 0.085) {
        let airyAmp = mix(0.038, 0.072, isMajor) * sWin;
        let dR = (sr - (airyBase - 0.011)) / 0.023;
        let dG = (sr - airyBase) / 0.022;
        let dB = (sr - (airyBase + 0.011)) / 0.023;
        let airyR = exp(-(dR * dR)) * airyAmp;
        let airyG = exp(-(dG * dG)) * airyAmp;
        let airyB = exp(-(dB * dB)) * airyAmp;
        airyChromatic = vec3<f32>(airyR, airyG, airyB) * mix(glowCol.xyz, vec3<f32>(0.65, 0.88, 1.0), 0.4);
      }

      var spike = 0.0;
      let spikeLen = mix(0.78, 0.94, isMajor);
      let spikeDecay = mix(2.85, 2.25, isMajor);
      let baseW = mix(0.017, 0.02, isMajor);
      if (sr < spikeLen) {
        let tx = max(0.0, 1.0 - sax / spikeLen);
        let wx = max(0.0036, baseW * pow(tx, 2.3));
        spike = spike + exp(-sax * spikeDecay) * tx * exp(-pow(say / wx, 2.0));

        let ty = max(0.0, 1.0 - say / spikeLen);
        let wy = max(0.0036, baseW * pow(ty, 2.3));
        spike = spike + exp(-say * spikeDecay) * ty * exp(-pow(sax / wy, 2.0));
      }

      var diag = 0.0;
      let diagLen = mix(0.38, 0.52, isMajor);
      if (sr < diagLen) {
        let d1 = abs(snxy.x + snxy.y) * 0.70710678;
        let d2 = abs(snxy.x - snxy.y) * 0.70710678;
        let td1 = max(0.0, 1.0 - d2 / diagLen);
        let wd1 = max(0.0035, 0.011 * td1 * td1);
        diag = diag + exp(-d2 * 4.3) * td1 * exp(-pow(d1 / wd1, 2.0));

        let td2 = max(0.0, 1.0 - d1 / diagLen);
        let wd2 = max(0.0035, 0.011 * td2 * td2);
        diag = diag + exp(-d1 * 4.3) * td2 * exp(-pow(d2 / wd2, 2.0));
      }

      var jwstHex = 0.0;
      if (isMajor > 0.5 && sr < 0.66) {
        let p60a = abs(snxy.x * 0.5 + snxy.y * 0.8660254);
        let a60a = abs(-snxy.x * 0.8660254 + snxy.y * 0.5);
        let th1 = max(0.0, 1.0 - a60a / 0.66);
        jwstHex = jwstHex + exp(-a60a * 3.6) * th1 * exp(-pow(p60a / max(0.0034, 0.01 * th1 * th1), 2.0));

        let p60b = abs(snxy.x * 0.5 - snxy.y * 0.8660254);
        let a60b = abs(snxy.x * 0.8660254 + snxy.y * 0.5);
        let th2 = max(0.0, 1.0 - a60b / 0.66);
        jwstHex = jwstHex + exp(-a60b * 3.6) * th2 * exp(-pow(p60b / max(0.0034, 0.01 * th2 * th2), 2.0));
      }

      let spikeShimmer = 0.93 + 0.07 * sin(timeSec * 3.0 + sr * 10.0 + phase);
      let totalSpikes = (spike * mix(0.95, 1.2, isMajor) + diag * 0.45 + jwstHex * 0.34) * spikeShimmer;

      let hotWhite = vec3<f32>(1.0, 0.99, 0.97) * (core * 1.55 + diamond * 0.32 + spike * 0.22);
      let midGlow = glowCol.xyz * (diamond * 0.82 + totalSpikes * 0.82 + corona * 0.95);
      let outerTint = tintCol.xyz * (corona * 0.65 + totalSpikes * 0.36);

      col = col + hotWhite + midGlow + outerTint + airyChromatic;
    }

    // 3. 极简低强度悬停/选中环绕微环（仅单道纤细发丝微环，按需计算极角避免无交互恒星浪费 atan2）
    let rPx = r * quadRadPx;

    if (interact > 0.5) {
      let thetaScreen = atan2(nxy.y, nxy.x);
      let isHover = select(0.0, 1.0, interact > 1.5);
      let ringR = clearancePx + mix(3.0, 3.8, isHover) * starScale;
      let dRing = abs(rPx - ringR);
      let arc = 0.56 + 0.44 * smoothstep(-0.25, 0.35, cos(thetaScreen * 2.0 - timeSec * 0.6));
      let thinRing = exp(-(dRing * dRing) / 0.44) * mix(0.78 + 0.22 * arc, arc, isHover);
      let ringAmp = mix(0.12, 0.17, isHover);
      let ringCol = mix(glowCol.xyz, vec3<f32>(0.76, 0.94, 1.0), 0.32);
      col = col + ringCol * (thinRing * ringAmp);
    } else if (roleCode > 0.5) {
      let anchorR = clearancePx + 2.5 * starScale;
      let dAnchor = abs(rPx - anchorR);
      let anchorRing = exp(-(dAnchor * dAnchor) / 0.42) * 0.075;
      col = col + glowCol.xyz * anchorRing;
    }

    return col * smoothWin;
  }`,
)

export interface GalaxyDrawParams {
  readonly field: GalaxyField
  readonly width: number
  readonly height: number
  readonly dpr: number
  readonly offset: { readonly x: number; readonly y: number }
  readonly zoom: number
  readonly progress: number
  readonly timeSec: number
  readonly hoveredStarId: string | null
  readonly selectedIds: ReadonlySet<string>
}

function serializeSelectedIds(ids: ReadonlySet<string>): string {
  if (ids.size === 0) return ''
  if (ids.size === 1) {
    for (const id of ids) return id
  }
  return Array.from(ids).join('\u0001')
}

function fract(x: number): number {
  return x - Math.floor(x)
}

/** 高质量 32 位确定性伪随机数生成器（消除准随机晶格斜纹与正弦哈希周期伪影）。 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 星座星河专用高性能实时 WebGPU 渲染器。
 * 绑定至 `StarryGalaxyOverlay.vue` 的 `<canvas>`，在设备丢失恢复时自动重建 `CanvasTarget`。
 */
export class GalaxyGpuRenderer {
  private readonly ctx: GPUContext
  private canvas: HTMLCanvasElement | null = null
  private target: CanvasTarget | null = null
  private unsubRecovered: (() => void) | null = null
  private compiledEpoch = -1
  private compiling = false
  private disposed = false

  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(0, 1, 1, 0, -10, 10)
  private readonly baseQuad = new PlaneGeometry(2, 2)

  // 全局共享 Uniforms
  private readonly uRes = uniform(new Vector2(1, 1))
  private readonly uTime = uniform(0)
  private readonly uView = uniform(new Vector4(0, 0, 1, 1))

  // Pass 1: 硬件多实例顶点驱动动态三维深空星空与漂移微晶流沙（拓扑不变时零 CPU 更新）
  private readonly dustPosBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustCfgBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustExtraBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustMotionBuf = new Float32Array(MAX_DUST_CAP * 4)
  private readonly dustPosAttr: InstancedBufferAttribute
  private readonly dustCfgAttr: InstancedBufferAttribute
  private readonly dustExtraAttr: InstancedBufferAttribute
  private readonly dustMotionAttr: InstancedBufferAttribute
  private readonly dustGeo = new InstancedBufferGeometry()
  private readonly dustMat: MeshBasicNodeMaterial
  private readonly dustMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastDustField: GalaxyField | null = null
  private cachedDustCount = 0

  // Pass 2: 极简三维深空微流星层（初始化一次性静态上传，运行期零 CPU 开销）
  private readonly meteorCfgBuf = new Float32Array(METEOR_SLOT_COUNT * 4)
  private readonly meteorCfgAttr: InstancedBufferAttribute
  private readonly meteorGeo = new InstancedBufferGeometry()
  private readonly meteorMat: MeshBasicNodeMaterial
  private readonly meteorMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>

  // Pass 3: 多实例恒定常态星轨层（脏标记缓存）
  private lineCap = INITIAL_LINE_CAP
  private lineEndpointsBuf = new Float32Array(INITIAL_LINE_CAP * 4)
  private lineColABuf = new Float32Array(INITIAL_LINE_CAP * 4)
  private lineColBBuf = new Float32Array(INITIAL_LINE_CAP * 4)
  private lineMetaBuf = new Float32Array(INITIAL_LINE_CAP * 4)
  private lineEndpointsAttr!: InstancedBufferAttribute
  private lineColAAttr!: InstancedBufferAttribute
  private lineColBAttr!: InstancedBufferAttribute
  private lineMetaAttr!: InstancedBufferAttribute
  private readonly lineGeo = new InstancedBufferGeometry()
  private readonly lineMat: MeshBasicNodeMaterial
  private readonly lineMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastLineField: GalaxyField | null = null
  private lastLineViewKey = ''
  private cachedLineCount = 0

  // Pass 4: 多实例光学衍射恒星层（脏标记缓存）
  private starCap = INITIAL_STAR_CAP
  private starGeomBuf = new Float32Array(INITIAL_STAR_CAP * 4)
  private starGlowBuf = new Float32Array(INITIAL_STAR_CAP * 4)
  private starTintBuf = new Float32Array(INITIAL_STAR_CAP * 4)
  private starStateBuf = new Float32Array(INITIAL_STAR_CAP * 4)
  private starAnimBuf = new Float32Array(INITIAL_STAR_CAP * 4)
  private starGeomAttr!: InstancedBufferAttribute
  private starGlowAttr!: InstancedBufferAttribute
  private starTintAttr!: InstancedBufferAttribute
  private starStateAttr!: InstancedBufferAttribute
  private starAnimAttr!: InstancedBufferAttribute
  private readonly starGeo = new InstancedBufferGeometry()
  private readonly starMat: MeshBasicNodeMaterial
  private readonly starMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  private lastStarField: GalaxyField | null = null
  private lastStarViewKey = ''
  private lastHoveredId: string | null = null
  private lastSelectedKey = ''
  private cachedStarCount = 0

  constructor(ctx: GPUContext) {
    this.ctx = ctx

    // 1. 构建硬件多实例顶点驱动动态三维深空星空与微晶流沙层（直接叠加于 #080b11 硬件清屏黑曜石背景）
    this.copyBaseQuadTo(this.dustGeo)
    this.dustPosAttr = new InstancedBufferAttribute(this.dustPosBuf, 4).setUsage(StaticDrawUsage)
    this.dustCfgAttr = new InstancedBufferAttribute(this.dustCfgBuf, 4).setUsage(StaticDrawUsage)
    this.dustExtraAttr = new InstancedBufferAttribute(this.dustExtraBuf, 4).setUsage(StaticDrawUsage)
    this.dustMotionAttr = new InstancedBufferAttribute(this.dustMotionBuf, 4).setUsage(StaticDrawUsage)
    this.dustGeo.setAttribute('aDustPos', this.dustPosAttr)
    this.dustGeo.setAttribute('aDustCfg', this.dustCfgAttr)
    this.dustGeo.setAttribute('aDustExtra', this.dustExtraAttr)
    this.dustGeo.setAttribute('aDustMotion', this.dustMotionAttr)
    this.dustGeo.instanceCount = 0

    this.dustMat = new MeshBasicNodeMaterial()
    this.dustMat.toneMapped = false
    this.dustMat.transparent = true
    this.dustMat.blending = AdditiveBlending
    this.dustMat.depthTest = false
    this.dustMat.depthWrite = false
    this.dustMat.side = DoubleSide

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
      resPx: this.uRes,
      viewVec: this.uView,
      timeSec: this.uTime,
    })
    const vDustUv = varying(
      wgslDustVertLocal({
        quadPos: positionGeometry,
        dustCfg: aDustCfg,
        dustMotion: aDustMotion,
        timeSec: this.uTime,
      }),
      'vGalDustUv',
    )
    const vDustCol = varying(
      wgslDustVertCol({
        dustPos: aDustPos,
        dustCfg: aDustCfg,
        dustExtra: aDustExtra,
        viewVec: this.uView,
        timeSec: this.uTime,
      }),
      'vGalDustCol',
    )
    this.dustMat.colorNode = wgslDustFrag({
      localInfo: vDustUv,
      dustCol: vDustCol,
    }) as unknown as Node<'vec3'>
    this.dustMat.opacityNode = float(1.0)

    this.dustMesh = new Mesh(this.dustGeo, this.dustMat)
    this.dustMesh.frustumCulled = false
    this.dustMesh.renderOrder = 0

    // 2. 构建极简三维深空微流星层（7 个错峰间歇流星槽位，全 GPU 周期哈希驱动）
    const meteorCycles = [4.1, 4.9, 5.7, 6.5, 7.3, 8.2, 9.3] as const
    const meteorActives = [0.86, 0.96, 1.05, 0.92, 1.14, 1.02, 1.22] as const
    const meteorAlphas = [3.6, 6.2, 9.4, 13.0, 5.0, 17.5, 8.0] as const
    for (let i = 0; i < METEOR_SLOT_COUNT; i++) {
      const base = i * 4
      this.meteorCfgBuf[base] = i + 1.37
      this.meteorCfgBuf[base + 1] = meteorCycles[i]!
      this.meteorCfgBuf[base + 2] = meteorActives[i]!
      this.meteorCfgBuf[base + 3] = meteorAlphas[i]!
    }
    this.copyBaseQuadTo(this.meteorGeo)
    this.meteorCfgAttr = new InstancedBufferAttribute(this.meteorCfgBuf, 4).setUsage(StaticDrawUsage)
    this.meteorGeo.setAttribute('aMeteorCfg', this.meteorCfgAttr)
    this.meteorGeo.instanceCount = METEOR_SLOT_COUNT

    this.meteorMat = new MeshBasicNodeMaterial()
    this.meteorMat.toneMapped = false
    this.meteorMat.transparent = true
    this.meteorMat.blending = AdditiveBlending
    this.meteorMat.depthTest = false
    this.meteorMat.depthWrite = false
    this.meteorMat.side = DoubleSide

    const aMeteorCfg = attribute('aMeteorCfg', 'vec4')
    this.meteorMat.positionNode = wgslMeteorVertPos({
      quadPos: positionGeometry,
      meteorCfg: aMeteorCfg,
      resPx: this.uRes,
      viewVec: this.uView,
      timeSec: this.uTime,
    })
    const vMeteorCoord = varying(
      wgslMeteorVertCoord({
        quadPos: positionGeometry,
        meteorCfg: aMeteorCfg,
        timeSec: this.uTime,
      }),
      'vGalMeteorCoord',
    )
    this.meteorMat.colorNode = wgslMeteorFrag({
      mCoord: vMeteorCoord,
    }) as unknown as Node<'vec3'>
    this.meteorMat.opacityNode = float(1.0)

    this.meteorMesh = new Mesh(this.meteorGeo, this.meteorMat)
    this.meteorMesh.frustumCulled = false
    this.meteorMesh.renderOrder = 0.5

    // 3. 构建多实例极简星轨层
    this.initLineGeometry(INITIAL_LINE_CAP)
    this.lineMat = new MeshBasicNodeMaterial()
    this.lineMat.toneMapped = false
    this.lineMat.transparent = true
    this.lineMat.blending = AdditiveBlending
    this.lineMat.depthTest = false
    this.lineMat.depthWrite = false
    this.lineMat.side = DoubleSide

    const aEndpoints = attribute('aEndpoints', 'vec4')
    const aColorA = attribute('aColorA', 'vec4')
    const aColorB = attribute('aColorB', 'vec4')
    const aLineMeta = attribute('aLineMeta', 'vec4')

    this.lineMat.positionNode = wgslLineVertPos({
      quadPos: positionGeometry,
      endpoints: aEndpoints,
      lineCfg: aLineMeta,
      resPx: this.uRes,
    })
    const vLineCoord = varying(
      wgslLineVertCoord({
        quadPos: positionGeometry,
        endpoints: aEndpoints,
        lineCfg: aLineMeta,
        resPx: this.uRes,
      }),
      'vGalLineCoord',
    )
    const vColA = varying(aColorA, 'vGalLineColA')
    const vColB = varying(aColorB, 'vGalLineColB')
    const vLineCfg = varying(aLineMeta, 'vGalLineCfg')

    this.lineMat.colorNode = wgslLineFrag({
      coordVec: vLineCoord,
      colA: vColA,
      colB: vColB,
      lineCfg: vLineCfg,
      timeSec: this.uTime,
    }) as unknown as Node<'vec3'>
    this.lineMat.opacityNode = float(1.0)

    this.lineMesh = new Mesh(this.lineGeo, this.lineMat)
    this.lineMesh.frustumCulled = false
    this.lineMesh.renderOrder = 1

    // 4. 构建多实例光学衍射恒星层
    this.initStarGeometry(INITIAL_STAR_CAP)
    this.starMat = new MeshBasicNodeMaterial()
    this.starMat.toneMapped = false
    this.starMat.transparent = true
    this.starMat.blending = AdditiveBlending
    this.starMat.depthTest = false
    this.starMat.depthWrite = false
    this.starMat.side = DoubleSide

    const aStarGeom = attribute('aStarGeom', 'vec4')
    const aStarGlow = attribute('aStarGlow', 'vec4')
    const aStarTint = attribute('aStarTint', 'vec4')
    const aStarState = attribute('aStarState', 'vec4')
    const aStarAnim = attribute('aStarAnim', 'vec4')

    this.starMat.positionNode = wgslStarVertPos({
      quadPos: positionGeometry,
      starGeom: aStarGeom,
      resPx: this.uRes,
    })
    const vStarLocal = varying(
      wgslStarVertLocal({
        quadPos: positionGeometry,
        starGeom: aStarGeom,
      }),
      'vGalStarLocal',
    )
    const vStarGlow = varying(aStarGlow, 'vGalStarGlow')
    const vStarTint = varying(aStarTint, 'vGalStarTint')
    const vStarState = varying(aStarState, 'vGalStarState')
    const vStarAnim = varying(aStarAnim, 'vGalStarAnim')

    this.starMat.colorNode = wgslStarFrag({
      starLocal: vStarLocal,
      glowCol: vStarGlow,
      tintCol: vStarTint,
      starState: vStarState,
      starAnim: vStarAnim,
      timeSec: this.uTime,
    }) as unknown as Node<'vec3'>
    this.starMat.opacityNode = float(1.0)

    this.starMesh = new Mesh(this.starGeo, this.starMat)
    this.starMesh.frustumCulled = false
    this.starMesh.renderOrder = 2

    this.scene.add(this.dustMesh, this.meteorMesh, this.lineMesh, this.starMesh)

    this.unsubRecovered = this.ctx.onRecovered(() => {
      if (this.disposed) return
      this.compiledEpoch = -1
      this.compiling = false
      this.invalidateCaches()
      if (this.canvas) {
        this.target = this.ctx.attach(this.canvas)
      }
    })
  }

  private invalidateCaches(): void {
    this.lastDustField = null
    this.lastLineField = null
    this.lastLineViewKey = ''
    this.lastStarField = null
    this.lastStarViewKey = ''
  }

  private copyBaseQuadTo(instGeo: InstancedBufferGeometry): void {
    instGeo.index = this.baseQuad.index
    instGeo.setAttribute('position', this.baseQuad.getAttribute('position')!)
    instGeo.setAttribute('uv', this.baseQuad.getAttribute('uv')!)
  }

  private initLineGeometry(cap: number): void {
    this.lineCap = cap
    this.lineEndpointsBuf = new Float32Array(cap * 4)
    this.lineColABuf = new Float32Array(cap * 4)
    this.lineColBBuf = new Float32Array(cap * 4)
    this.lineMetaBuf = new Float32Array(cap * 4)

    this.copyBaseQuadTo(this.lineGeo)
    this.lineEndpointsAttr = new InstancedBufferAttribute(this.lineEndpointsBuf, 4).setUsage(DynamicDrawUsage)
    this.lineColAAttr = new InstancedBufferAttribute(this.lineColABuf, 4).setUsage(DynamicDrawUsage)
    this.lineColBAttr = new InstancedBufferAttribute(this.lineColBBuf, 4).setUsage(DynamicDrawUsage)
    this.lineMetaAttr = new InstancedBufferAttribute(this.lineMetaBuf, 4).setUsage(DynamicDrawUsage)

    this.lineGeo.setAttribute('aEndpoints', this.lineEndpointsAttr)
    this.lineGeo.setAttribute('aColorA', this.lineColAAttr)
    this.lineGeo.setAttribute('aColorB', this.lineColBAttr)
    this.lineGeo.setAttribute('aLineMeta', this.lineMetaAttr)
    this.lineGeo.instanceCount = 0
    this.lastLineField = null
  }

  private initStarGeometry(cap: number): void {
    this.starCap = cap
    this.starGeomBuf = new Float32Array(cap * 4)
    this.starGlowBuf = new Float32Array(cap * 4)
    this.starTintBuf = new Float32Array(cap * 4)
    this.starStateBuf = new Float32Array(cap * 4)
    this.starAnimBuf = new Float32Array(cap * 4)

    this.copyBaseQuadTo(this.starGeo)
    this.starGeomAttr = new InstancedBufferAttribute(this.starGeomBuf, 4).setUsage(DynamicDrawUsage)
    this.starGlowAttr = new InstancedBufferAttribute(this.starGlowBuf, 4).setUsage(DynamicDrawUsage)
    this.starTintAttr = new InstancedBufferAttribute(this.starTintBuf, 4).setUsage(DynamicDrawUsage)
    this.starStateAttr = new InstancedBufferAttribute(this.starStateBuf, 4).setUsage(DynamicDrawUsage)
    this.starAnimAttr = new InstancedBufferAttribute(this.starAnimBuf, 4).setUsage(DynamicDrawUsage)

    this.starGeo.setAttribute('aStarGeom', this.starGeomAttr)
    this.starGeo.setAttribute('aStarGlow', this.starGlowAttr)
    this.starGeo.setAttribute('aStarTint', this.starTintAttr)
    this.starGeo.setAttribute('aStarState', this.starStateAttr)
    this.starGeo.setAttribute('aStarAnim', this.starAnimAttr)
    this.starGeo.instanceCount = 0
    this.lastStarField = null
  }

  /** 仅在节点图拓扑变更时重建一次动态三维深空透视星空与立体漂移微晶星砂缓冲。 */
  private rebuildDustInstances(field: GalaxyField): void {
    const rng = createMulberry32(0x9e3779b9 ^ (field.stars.length * 2654435761))
    let count = 0
    let prevU = 0.5
    let prevV = 0.5
    let prevDepthNorm = 0.45

    // 1. 动态三维深空透视星场：全向有界随机范围漫游 + 双谐波闪烁与亮星微十字星芒（零单向持续平移）
    for (let i = 0; i < BG_DUST_COUNT; i++) {
      let u: number
      let v: number
      let depthNorm: number
      const isCompanion = i > 0 && rng() < 0.24

      // 约 24% 概率生成三维空间邻近伴星/微星簇（围绕各自锚点在有界范围内柔和游弋，始终维持双星聚落结构）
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

      // 连续三维深度 alpha = Z_s / f ∈ [1.8, 43.8]：近景星游弋与缩放开合灵动，远景宇宙底星沉稳深邃
      const depthAlpha = 1.8 + 42.0 * Math.pow(depthNorm, 1.82)
      const sMin = BG_TILE_MIN_ZOOM / (1 + depthAlpha * BG_TILE_MIN_ZOOM)
      const sRef = 0.1 / (1 + depthAlpha * 0.1)
      const refRho = sRef / sMin
      const maxRho = (0.16 / (1 + depthAlpha * 0.16)) / sMin

      // 天文幂律星等：约 29% 主背景星在 4% 全景俯瞰下即清晰可见，其余微星随视角向深空推进自然浮现
      const magCurve = Math.pow(rng(), 2.45)
      const nearBias = 1 - depthNorm * 0.45
      const isPrimarySkyStar = i % 10 < 3 || magCurve > 0.4
      const emergeSpan = Math.max(0.18, (maxRho - 1.0) * 0.82)
      const emergeRho = isPrimarySkyStar ? 0.78 : 1.01 + Math.pow(rng(), 1.15) * emergeSpan

      const hasStarCross = magCurve > 0.28
      const crossGain = hasStarCross ? Math.min(1, (magCurve - 0.28) * 1.45 + 0.25) : 0
      const baseRad = (0.95 + magCurve * 2.45 + rng() * 0.36) * (0.8 + nearBias * 0.34)
      const radiusPx = hasStarCross ? baseRad * 1.24 : baseRad
      const amp = (0.028 + magCurve * 0.185 + rng() * 0.028) * (0.78 + nearBias * 0.36)
      const phase = rng() * Math.PI * 2
      const twinkleFreq = 0.78 + Math.pow(rng(), 1.15) * 3.65
      const twinkleDepth = 0.34 + rng() * 0.5

      // 每颗星独立随机的有界漫游半径、旋向符号与角速度（无任何固定方向偏移）
      const rangeScale = isCompanion ? 0.72 : 1.0
      const signX = rng() < 0.5 ? -1 : 1
      const signY = rng() < 0.5 ? -1 : 1
      const rangeWx = signX * (55 + Math.pow(rng(), 0.85) * 185) * rangeScale
      const rangeWy = signY * (55 + Math.pow(rng(), 0.85) * 185) * rangeScale
      const wanderFreq = 0.38 + Math.pow(rng(), 1.1) * 0.74
      const colorTemp = rng()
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
      this.dustExtraBuf[base + 3] = colorTemp

      this.dustMotionBuf[base] = rangeWx
      this.dustMotionBuf[base + 1] = rangeWy
      this.dustMotionBuf[base + 2] = wanderFreq
      this.dustMotionBuf[base + 3] = crossGain
      count++
    }

    // 2. 星座周边沿输入->输出方向随机漂移的微晶星砂（极坐标高斯径向散布 + 独立随机速度/尺寸/亮度）
    const stars = field.stars
    const lines = field.lines
    if (stars.length > 0) {
      const sparkCount = Math.min(MAX_FLOW_SPARKS, Math.max(36, Math.round(stars.length * 3.12)))
      const defaultDirX = Math.cos(field.band.angle)
      const defaultDirY = Math.sin(field.band.angle)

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
          // 近似高斯横向散布（中间稍密、向外自然稀疏，消除矩形条带感）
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
        const driftRate = 0.075 + rng() * 0.135
        const radiusPx = 1.05 + mag * 1.75 + rng() * 0.3
        const amp = 0.045 + mag * 0.165
        // 围绕 Z = 0 星座平面赋予 [-0.82, +2.18] 的微立体深度偏移，使星团尘埃具备真实三维体包络感
        const sparkAlpha = -0.82 + Math.pow(rng(), 1.1) * 3.0
        const base = count * 4

        this.dustPosBuf[base] = wx
        this.dustPosBuf[base + 1] = wy
        this.dustPosBuf[base + 2] = jDirX * driftWorld
        this.dustPosBuf[base + 3] = jDirY * driftWorld

        this.dustCfgBuf[base] = 2 + sparkAlpha
        this.dustCfgBuf[base + 1] = rng()
        this.dustCfgBuf[base + 2] = radiusPx
        this.dustCfgBuf[base + 3] = 1.4 + rng() * 2.8

        this.dustExtraBuf[base] = amp
        this.dustExtraBuf[base + 1] = driftRate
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

  /** 绑定或切换输出 `<canvas>` 表面。 */
  setCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.disposed) return
    if (this.canvas === canvas) return
    if (this.target) {
      this.ctx.detach(this.target)
      this.target = null
    }
    this.canvas = canvas
    if (canvas && this.ctx.status.value === 'ready') {
      this.target = this.ctx.attach(canvas)
    }
  }

  /** 按需同步脏缓冲并交由 WebGPU 执行单帧超轻量绘制。 */
  render(params: GalaxyDrawParams, onCompiled?: () => void): void {
    if (this.disposed || !this.canvas || this.ctx.status.value !== 'ready') return
    if (!this.target) {
      this.target = this.ctx.attach(this.canvas)
    }

    // 首次进入或显卡恢复后先执行一次后台异步 WGSL 管线预编译，确保主线程零卡顿
    if (this.compiledEpoch !== this.ctx.epoch) {
      if (!this.compiling) {
        this.compiling = true
        const targetEpoch = this.ctx.epoch
        this.dustMesh.visible = true
        this.meteorMesh.visible = true
        this.lineMesh.visible = true
        this.starMesh.visible = true
        this.dustGeo.instanceCount = 1
        this.meteorGeo.instanceCount = 1
        this.lineGeo.instanceCount = 1
        this.starGeo.instanceCount = 1
        void this.ctx
          .compileCustomScene(this.scene, this.camera)
          .then(() => {
            if (!this.disposed && this.ctx.epoch === targetEpoch) {
              this.invalidateCaches()
              this.compiledEpoch = targetEpoch
              onCompiled?.()
            }
          })
          .catch(() => {
            this.invalidateCaches()
            this.compiledEpoch = targetEpoch
          })
          .finally(() => {
            this.compiling = false
          })
      }
      return
    }

    // 保持与 DOM CSS 逻辑像素 1:1 浮点对齐，避免高分屏小数宽高取整造成文字与恒星亚像素偏移
    const w = Math.max(1, params.width)
    const h = Math.max(1, params.height)
    const pixelW = Math.max(1, Math.round(w * params.dpr))
    const pixelH = Math.max(1, Math.round(h * params.dpr))

    const ox = params.offset.x
    const oy = params.offset.y
    const z = params.zoom
    const starScale = computeStarZoomScale(z)
    const lineScale = 0.78 + 0.3 * starScale

    if (this.camera.right !== w || this.camera.top !== h) {
      this.camera.left = 0
      this.camera.right = w
      this.camera.top = h
      this.camera.bottom = 0
      this.camera.updateProjectionMatrix()
    }

    this.uRes.value.set(w, h)
    this.uTime.value = params.timeSec
    this.uView.value.set(ox, oy, z, starScale)
    this.meteorGeo.instanceCount = METEOR_SLOT_COUNT
    this.meteorMesh.visible = true

    // 1. 硬件实例化星尘：仅在节点图拓扑对象变化时上传一次，动画/平移/缩放期零开销
    if (this.lastDustField !== params.field) {
      this.rebuildDustInstances(params.field)
    } else {
      this.dustGeo.instanceCount = this.cachedDustCount
      this.dustMesh.visible = this.cachedDustCount > 0
    }

    const viewKey = `${w}|${h}|${ox}|${oy}|${z}`
    const stars = params.field.stars
    const lines = params.field.lines

    // 3. 星轨实例缓冲：仅在拓扑或视口变化时重算上传（悬停/选中或纯时间动画期零重算、零上传）
    if (this.lastLineField !== params.field || this.lastLineViewKey !== viewKey) {
      if (lines.length > this.lineCap) {
        this.initLineGeometry(Math.max(this.lineCap * 2, lines.length + 64))
      }

      let lineCount = 0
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

        const dx = bx - ax
        const dy = by - ay
        const dist = Math.hypot(dx, dy)
        if (dist <= 3) continue

        const clearA = Math.min(a.clearance * starScale * 0.6, dist * 0.28)
        const clearB = Math.min(b.clearance * starScale * 0.6, dist * 0.28)
        const ux = dx / dist
        const uy = dy / dist
        const x1 = ax + ux * clearA
        const y1 = ay + uy * clearA
        const x2 = bx - ux * clearB
        const y2 = by - uy * clearB

        const colA = PALETTE_GLOW[line.fromPalette]!
        const colB = PALETTE_GLOW[line.toPalette]!
        const base = lineCount * 4

        this.lineEndpointsBuf[base] = x1
        this.lineEndpointsBuf[base + 1] = y1
        this.lineEndpointsBuf[base + 2] = x2
        this.lineEndpointsBuf[base + 3] = y2

        this.lineColABuf[base] = colA[0]
        this.lineColABuf[base + 1] = colA[1]
        this.lineColABuf[base + 2] = colA[2]
        this.lineColABuf[base + 3] = 0

        this.lineColBBuf[base] = colB[0]
        this.lineColBBuf[base + 1] = colB[1]
        this.lineColBBuf[base + 2] = colB[2]
        this.lineColBBuf[base + 3] = line.pulsePhase

        this.lineMetaBuf[base] = line.fromStage
        this.lineMetaBuf[base + 1] = lineScale
        this.lineMetaBuf[base + 2] = line.jitter
        this.lineMetaBuf[base + 3] = 0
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
      this.lastLineField = params.field
      this.lastLineViewKey = viewKey
    } else {
      this.lineGeo.instanceCount = this.cachedLineCount
      this.lineMesh.visible = this.cachedLineCount > 0
    }

    // 4. 恒星实例缓冲：仅在拓扑、视口或悬停/选中目标实际变化时重算上传
    const selectedKey = serializeSelectedIds(params.selectedIds)
    if (
      this.lastStarField !== params.field ||
      this.lastStarViewKey !== viewKey ||
      this.lastHoveredId !== params.hoveredStarId ||
      this.lastSelectedKey !== selectedKey
    ) {
      if (stars.length > this.starCap) {
        this.initStarGeometry(Math.max(this.starCap * 2, stars.length + 64))
      }

      let starCount = 0
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i]!
        const sx = s.worldX * z + ox
        const sy = s.worldY * z + oy
        const isHovered = params.hoveredStarId === s.id
        const isSelected = params.selectedIds.has(s.id)
        const isAnchor = s.role !== 'normal'
        const boost = isHovered ? 1.06 : isSelected ? 1.03 : isAnchor ? 1.05 : 1
        const quadRad = s.spriteRadius * 1.15 * starScale * boost

        if (sx + quadRad < 0 || sx - quadRad > w || sy + quadRad < 0 || sy - quadRad > h) {
          continue
        }

        const glow = PALETTE_GLOW[s.paletteIdx]!
        const tint = PALETTE_TINT[s.paletteIdx]!
        const roleCode = s.role === 'output' ? 2 : s.role === 'input' ? 1 : 0
        const interact = isHovered ? 2 : isSelected ? 1 : 0
        const base = starCount * 4

        this.starGeomBuf[base] = sx
        this.starGeomBuf[base + 1] = sy
        this.starGeomBuf[base + 2] = quadRad
        this.starGeomBuf[base + 3] = s.clearance * starScale

        this.starGlowBuf[base] = glow[0]
        this.starGlowBuf[base + 1] = glow[1]
        this.starGlowBuf[base + 2] = glow[2]
        this.starGlowBuf[base + 3] = 1

        this.starTintBuf[base] = tint[0]
        this.starTintBuf[base + 1] = tint[1]
        this.starTintBuf[base + 2] = tint[2]
        this.starTintBuf[base + 3] = 1

        this.starStateBuf[base] = s.magnitude
        this.starStateBuf[base + 1] = roleCode
        this.starStateBuf[base + 2] = interact
        this.starStateBuf[base + 3] = s.phase

        this.starAnimBuf[base] = s.twinkleSpeed
        this.starAnimBuf[base + 1] = starScale
        this.starAnimBuf[base + 2] = s.degree
        this.starAnimBuf[base + 3] = 0
        starCount++
      }

      this.cachedStarCount = starCount
      this.starGeo.instanceCount = starCount
      this.starMesh.visible = starCount > 0
      if (starCount > 0) {
        this.starGeomAttr.needsUpdate = true
        this.starGlowAttr.needsUpdate = true
        this.starTintAttr.needsUpdate = true
        this.starStateAttr.needsUpdate = true
        this.starAnimAttr.needsUpdate = true
      }
      this.lastStarField = params.field
      this.lastStarViewKey = viewKey
      this.lastHoveredId = params.hoveredStarId
      this.lastSelectedKey = selectedKey
    } else {
      this.starGeo.instanceCount = this.cachedStarCount
      this.starMesh.visible = this.cachedStarCount > 0
    }

    this.ctx.renderCustomScene(this.target, pixelW, pixelH, this.scene, this.camera)
  }

  /** 彻底释放 WebGPU `CanvasTarget`、多实例几何缓冲与节点材质。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubRecovered?.()
    this.unsubRecovered = null
    if (this.target) {
      this.ctx.detach(this.target)
      this.target = null
    }
    this.canvas = null
    this.baseQuad.dispose()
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
