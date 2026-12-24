/**
 * 星座星河（Starry Galaxy）实例绘制的原生 WGSL 着色器核定义：
 * 0. 远景分层星群（Pass 0）；
 * 1. 动态三维透视深空星空与立体微晶流沙（Pass 1）；
 * 2. 周期哈希三维深空微流星（Pass 2）；
 * 3. 银蓝细线星轨与单向流光（Pass 3）；
 * 4. 多实例光学衍射恒星与选中环（Pass 4，`twinkleSpeed` 打包至 `glowCol.w`）。
 */

import { wgslFn } from 'three/tsl'
import { FunctionNode, type Node } from 'three/webgpu'
import { BG_TILE_MIN_ZOOM } from './galaxyField'

const TILE_Z = BG_TILE_MIN_ZOOM.toFixed(3)

// ── 共享 WGSL 辅助函数（消除同通道多顶点核之间的重复投影与闪烁数学） ──

/** 返回 `vec4(rho, emergeVis, relApproach, glint)`，供深空星尘位置/局部半径/颜色三核共用。 */
const galDustBgMetrics = new FunctionNode(
  `fn galDustBgMetrics(
    dustPos: vec4<f32>,
    dustCfg: vec4<f32>,
    dustExtra: vec4<f32>,
    z: f32,
    timeSec: f32
  ) -> vec4<f32> {
    let alpha = dustPos.z;
    let sCur = z / (1.0 + alpha * z);
    let sMin = ${TILE_Z} / (1.0 + alpha * ${TILE_Z});
    let rho = sCur / sMin;
    let emergeVis = smoothstep(dustCfg.w, dustCfg.w + 0.38, rho);
    let relApproach = clamp(rho / max(dustExtra.y, 0.1), 0.54, 1.82);
    let slowW = 0.5 + 0.5 * sin(timeSec * dustCfg.z + dustCfg.y);
    let fastW = 0.5 + 0.5 * sin(timeSec * (dustCfg.z * 2.31 + 1.1) - dustCfg.y * 1.61);
    let glint = pow(slowW * fastW, 2.1);
    return vec4<f32>(rho, emergeVis, relApproach, glint);
  }`,
  [],
  'wgsl',
)

/** 近似叠加像素覆盖范围，避免远景星点在低 DPR 下闪烁或扩散成模糊光斑。 */
const galDustKernel = new FunctionNode(
  `fn galDustKernel(rad: f32, pxCss: f32) -> vec3<f32> {
    let sigma = max(rad * 0.215, 0.11);
    let filtered = sqrt(sigma * sigma + 0.09 * pxCss * pxCss);
    return vec3<f32>(sigma, filtered, max(3.25 * rad, 3.6 * filtered));
  }`,
  [],
  'wgsl',
)

/** 返回星轨端点经截距缩进后的屏幕几何 `vec4(p1.x, p1.y, p2.x, p2.y)`。 */
const galLineEndpointsScreen = new FunctionNode(
  `fn galLineEndpointsScreen(
    endpoints: vec4<f32>,
    lineCfg: vec4<f32>,
    rh: f32,
    viewVec: vec4<f32>
  ) -> vec4<f32> {
    let z = max(viewVec.z, 0.005);
    let starScale = max(viewVec.w, 0.35);
    let ax = endpoints.x * z + viewVec.x;
    let ay = endpoints.y * z + viewVec.y;
    let bx = endpoints.z * z + viewVec.x;
    let by = endpoints.w * z + viewVec.y;
    let dScreen = vec2<f32>(bx - ax, by - ay);
    let fullDist = max(length(dScreen), 0.001);
    let clearA = min(lineCfg.y * starScale * 0.28, fullDist * 0.2);
    let clearB = min(lineCfg.w * starScale * 0.28, fullDist * 0.2);
    let uDir = dScreen / fullDist;
    return vec4<f32>(
      ax + uDir.x * clearA,
      rh - (ay + uDir.y * clearA),
      bx - uDir.x * clearB,
      rh - (by - uDir.y * clearB)
    );
  }`,
  [],
  'wgsl',
)

/** 由锚点类型和选中状态确定恒星尺寸。 */
const galStarBoost = new FunctionNode(
  `fn galStarBoost(starState: vec4<f32>) -> f32 {
    let roleCode = starState.y;
    if (starState.z > 0.5) { return 1.03; }
    if (roleCode > 0.5) { return 1.05; }
    return 1.0;
  }`,
  [],
  'wgsl',
)

// ── 远景星点。三个深度共用一次实例绘制，只在星点覆盖的像素上计算光核。 ──

export const STAR_TILE_SIZE = 128
export const STARS_PER_TILE = 192
export const STAR_TILE_ZOOM_POWER = 0.13

const galaxyRandom = new FunctionNode(
  `fn galaxyRandom(key: u32) -> vec4<f32> {
    var h = key + vec4<u32>(13u, 53u, 97u, 193u);
    h = (h ^ (h >> vec4<u32>(16u))) * 0x7feb352du;
    h = (h ^ (h >> vec4<u32>(15u))) * 0x846ca68bu;
    return vec4<f32>(h) * (1.0 / 4294967296.0);
  }`,
  [],
  'wgsl',
)

/** 以世界分块和组内序号生成星群，同一相机下始终得到相同的星点。 */
export const wgslDistantStar = wgslFn<Record<string, Node>>(
  `fn (
    index: u32,
    columns: f32,
    seed: f32,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>
  ) -> vec4<f32> {
    let tile = index / ${STARS_PER_TILE}u;
    let slot = index % ${STARS_PER_TILE}u;
    let group = slot / 8u;
    let layer = group % 6u;
    let farLayer = layer < 3u;
    let nearLayer = layer == 5u;
    let depth = select(select(48.0, 110.0, farLayer), 16.0, nearLayer);
    let zoomPower = select(select(0.095, 0.06, farLayer), ${STAR_TILE_ZOOM_POWER}, nearLayer);
    let scale = pow(viewVec.z * 5.0, zoomPower);
    let span = ${STAR_TILE_SIZE}.0 * scale;
    let center = 0.5 * resInfo.xy;
    let offset = center + (viewVec.xy - center) / (1.0 + depth * viewVec.z);
    let start = floor(-offset / span) - 1.0;
    let cell = start + vec2<f32>(vec2<u32>(tile % u32(columns), tile / u32(columns)));
    let id = bitcast<vec2<u32>>(vec2<i32>(cell));
    let key = id.x * 0x9e3779b9u + id.y * 0x85ebca6bu + u32(seed);
    let cluster = galaxyRandom(key + group * 0x27d4eb2du);
    let rnd = galaxyRandom(key + slot * 0x165667b1u + 0x68bc21ebu);
    // 亮星群覆盖更宽的范围，允许暗星聚成更细小的星簇。
    let spread = select(0.14, 0.38, nearLayer) + 0.85 * cluster.z;
    let pos = (cell + cluster.xy + (rnd.xy - 0.5) * spread) * span + offset;

    let size = (0.19 + 0.125 * rnd.z) * scale;
    let variance = size * size + 0.09 * resInfo.w * resInfo.w;
    let gain = select(select(0.82, 0.29, farLayer), 3.6, nearLayer);
    let brightness = gain * (0.055 + 0.945 * rnd.z * rnd.z) * (0.62 + 0.65 * cluster.w) * (0.75 + 0.5 * rnd.w);
    let fade = 1.0 - 0.65 * smoothstep(0.24, 0.74, length(pos / resInfo.xy - 0.5));
    let compact = 1.0 - smoothstep(330.0, 775.0, min(resInfo.x, resInfo.y));
    let energy = brightness * fade * (1.0 + 0.28 * compact) * size * size / variance;
    return vec4<f32>(pos.x, resInfo.y - pos.y, sqrt(variance), energy);
  }`,
  [galaxyRandom],
)

export const wgslDistantStarFrag = wgslFn<Record<string, Node>>(
  `fn (local: vec3<f32>) -> vec3<f32> {
    let tint = mix(vec3<f32>(0.32, 0.64, 1.0), vec3<f32>(0.76, 0.89, 1.0), smoothstep(0.12, 1.05, local.z));
    return tint * local.z * exp(-0.5 * dot(local.xy, local.xy));
  }`,
)

// ── Pass 1: 动态三维透视深空星空与立体微晶流沙 ──

/** Pass 1 顶点位置核：计算背景深空星尘与沿流线漂移微晶流沙的屏幕空间投影坐标与透视半径。 */
export const wgslDustVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    dustPos: vec4<f32>,
    dustCfg: vec4<f32>,
    dustExtra: vec4<f32>,
    dustMotion: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let rw = max(resInfo.x, 1.0);
    let rh = max(resInfo.y, 1.0);
    let pxCss = max(resInfo.w, 0.25);
    let cx = rw * 0.5;
    let cy = rh * 0.5;
    let z = max(viewVec.z, 0.005);

    var sx = 0.0;
    var sy = 0.0;
    var rad = 2.0;

    if (dustCfg.x < 0.5) {
      let m = galDustBgMetrics(dustPos, dustCfg, dustExtra, z, timeSec);
      let rho = m.x;
      let emergeVis = m.y;
      let relApproach = m.z;
      let glint = m.w;

      let alpha = dustPos.z;
      let sMin = ${TILE_Z} / (1.0 + alpha * ${TILE_Z});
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
      sx = cx + (fract(dustPos.x + camShiftU) - 0.5) * (padW * rho);
      sy = cy + (fract(dustPos.y + camShiftV) - 0.5) * (padH * rho);
      rad = dustPos.w * pow(relApproach, 0.38) * (0.88 + 0.34 * glint);

      if (emergeVis <= 0.002) {
        return vec3<f32>(-9999.0, -9999.0, -1.5);
      }
    } else {
      let sparkAlpha = dustCfg.x - 2.0;
      let ph = fract(timeSec * dustExtra.y + dustCfg.y);
      let wx = dustPos.x + dustPos.z * (ph - 0.35);
      let wy = dustPos.y + dustPos.w * (ph - 0.35);
      let invDepth = 1.0 / max(0.38, 1.0 + sparkAlpha * z);
      sx = cx + ((wx * z + viewVec.x) - cx) * invDepth;
      sy = cy + ((wy * z + viewVec.y) - cy) * invDepth;
      rad = dustCfg.z * clamp(viewVec.w * pow(invDepth, 0.35), 0.55, 1.35);
    }

    let quadRad = galDustKernel(rad, pxCss).z;

    if (sx + quadRad < -2.0 || sx - quadRad > rw + 2.0 || sy + quadRad < -2.0 || sy - quadRad > rh + 2.0) {
      return vec3<f32>(-9999.0, -9999.0, -1.5);
    }
    return vec3<f32>(sx + quadPos.x * quadRad, (rh - sy) + quadPos.y * quadRad, -1.5);
  }`,
  [galDustBgMetrics, galDustKernel],
)

/** Pass 1 顶点局部坐标核：输出四边形片元的归一化局部 UV 与径向缩放参数供片元衰减使用。 */
export const wgslDustVertLocal = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    dustPos: vec4<f32>,
    dustCfg: vec4<f32>,
    dustExtra: vec4<f32>,
    dustMotion: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec4<f32> {
    let pxCss = max(resInfo.w, 0.25);
    let z = max(viewVec.z, 0.005);
    var rad = 2.0;
    var crossAmp = 0.22;

    if (dustCfg.x < 0.5) {
      let m = galDustBgMetrics(dustPos, dustCfg, dustExtra, z, timeSec);
      rad = dustPos.w * pow(m.z, 0.38) * (0.88 + 0.34 * m.w);
      crossAmp = dustMotion.w * (0.28 + 0.72 * m.w);
    } else {
      let sparkAlpha = dustCfg.x - 2.0;
      let invDepth = 1.0 / max(0.38, 1.0 + sparkAlpha * z);
      rad = dustCfg.z * clamp(viewVec.w * pow(invDepth, 0.35), 0.55, 1.35);
    }

    let quadRad = galDustKernel(rad, pxCss).z;
    return vec4<f32>(quadPos.x * quadRad, quadPos.y * quadRad, rad, crossAmp);
  }`,
  [galDustBgMetrics, galDustKernel],
)

/** Pass 1 顶点颜色核：按星尘深度、涌现渐变与双频闪烁波形计算线性 HDR 发光色。 */
export const wgslDustVertCol = wgslFn<Record<string, Node>>(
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
    let tintCold = mix(vec3<f32>(0.16, 0.46, 1.0), vec3<f32>(0.79, 0.91, 1.0), smoothstep(0.0, 0.63, cTemp));
    let tint = mix(tintCold, vec3<f32>(1.0, 0.78, 0.65), smoothstep(0.85, 1.0, cTemp));

    if (dustCfg.x < 0.5) {
      let z = max(viewVec.z, 0.005);
      let m = galDustBgMetrics(dustPos, dustCfg, dustExtra, z, timeSec);
      let depthFlux = m.y * pow(m.z, 0.62);
      let slowW = 0.5 + 0.5 * sin(timeSec * dustCfg.z + dustCfg.y);
      let fastW = 0.5 + 0.5 * sin(timeSec * (dustCfg.z * 2.31 + 1.1) - dustCfg.y * 1.61);
      let waveMix = 0.55 * slowW + 0.45 * fastW;
      let twinkle = (1.0 - twinkleDepth * 0.84) + twinkleDepth * waveMix + m.w * 0.38;
      let liveTint = mix(tint, vec3<f32>(0.93, 0.98, 1.0), m.w * 0.42);
      return liveTint * (twinkle * amp * depthFlux);
    }
    let ph = fract(timeSec * dustExtra.y + dustCfg.y);
    let lifeFade = 1.0 - abs(ph * 2.0 - 1.0);
    let shimmer = (1.0 - twinkleDepth) + twinkleDepth * (0.5 + 0.5 * sin(timeSec * dustCfg.w + dustCfg.y * 1.7));
    return tint * (lifeFade * shimmer * amp);
  }`,
  [galDustBgMetrics],
)

/** Pass 1 片元着色核：绘制柔和径向星点核与外圈大气微光散射。 */
export const wgslDustFrag = wgslFn<Record<string, Node>>(
  `fn (localInfo: vec4<f32>, dustCol: vec3<f32>, resInfo: vec4<f32>) -> vec3<f32> {
    let dxy = localInfo.xy;
    let rad = max(localInfo.z, 0.35);
    let crossAmp = localInfo.w;
    let pxCss = max(resInfo.w, 0.25);

    let kernel = galDustKernel(rad, pxCss);
    let sigma0 = kernel.x;
    let sigmaEff = kernel.y;
    let quadRad = kernel.z;

    let r2Px = dot(dxy, dxy);
    let qn2 = r2Px / (quadRad * quadRad);
    if (qn2 >= 1.0) { return vec3<f32>(0.0); }

    let fluxCore = pow(sigma0 / sigmaEff, 1.35);
    let halo0 = max(rad * 0.88, 0.28);
    let haloEff = sqrt(halo0 * halo0 + 0.16 * pxCss * pxCss);
    let fluxHalo = pow(halo0 / haloEff, 1.35);

    let core = exp(-r2Px / (2.0 * sigmaEff * sigmaEff)) * 1.68 * fluxCore
             + exp(-r2Px / (2.0 * haloEff * haloEff)) * 0.062 * fluxHalo;

    var cross = 0.0;
    if (crossAmp > 0.015) {
      let ax = sqrt(dxy.x * dxy.x + (0.65 * pxCss) * (0.65 * pxCss));
      let ay = sqrt(dxy.y * dxy.y + (0.65 * pxCss) * (0.65 * pxCss));
      let rayW0 = max(rad * 0.095, 0.14);
      let rayMin = 0.5 * pxCss;
      let rayWEff = sqrt(rayW0 * rayW0 + rayMin * rayMin);
      let rayScale = pow(rayW0 / rayWEff, 0.72);
      let rayLen = max(rad * 0.96, 1.35 * pxCss);
      cross = (
        exp(-(dxy.y * dxy.y) / (rayWEff * rayWEff)) * exp(-ax / rayLen) +
        exp(-(dxy.x * dxy.x) / (rayWEff * rayWEff)) * exp(-ay / rayLen)
      ) * crossAmp * rayScale;
    }

    let edgeWin = 1.0 - qn2;
    // 小窗下减弱星尘亮度，让节点星保持清晰。
    let skyArea = resInfo.x * resInfo.y;
    let exposure = 0.29 + 0.71 * smoothstep(110000.0, 720000.0, skyArea);
    return dustCol * ((core + cross * 1.05) * exposure * edgeWin * edgeWin);
  }`,
  [galDustKernel],
)

// ── Pass 2: 极简三维深空微流星 ──

/** Pass 2 顶点位置核：按时间周期哈希生成三维深空微流星的轨迹线段与视差缩放。 */
export const wgslMeteorVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    meteorCfg: vec4<f32>,
    resInfo: vec4<f32>,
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
    let d = dot(p3, vec3<f32>(p3.y, p3.z, p3.x) + vec3<f32>(33.33, 33.33, 33.33));
    let q = p3 + vec3<f32>(d, d, d);
    let h1 = fract((q.x + q.y) * q.z);
    let h2 = fract((q.x + q.z) * q.y);
    let h3 = fract((q.y + q.z) * q.x);

    let rw = max(resInfo.x, 1.0);
    let rh = max(resInfo.y, 1.0);
    let pxCss = max(resInfo.w, 0.25);
    let cx = rw * 0.5;
    let cy = rh * 0.5;
    let z = max(viewVec.z, 0.005);

    let alpha = meteorCfg.w;
    let sCur = z / (1.0 + alpha * z);
    let sMin = ${TILE_Z} / (1.0 + alpha * ${TILE_Z});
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
    let halfW = max(2.5, 3.0 * pxCss);

    let headCam = vec2<f32>(headScreen.x, rh - headScreen.y);
    let dirCam = vec2<f32>(dirScreen.x, -dirScreen.y);
    let perpCam = vec2<f32>(-dirCam.y, dirCam.x);
    let uAlong = quadPos.x * 0.5 + 0.5;
    let posCam = headCam - dirCam * ((1.0 - uAlong) * tailPx) + perpCam * (quadPos.y * halfW);
    return vec3<f32>(posCam.x, posCam.y, -1.35);
  }`,
)

/** Pass 2 顶点局部坐标核：传递流星沿长度/宽度的归一化参数坐标及生命周期亮度包络。 */
export const wgslMeteorVertCoord = wgslFn<Record<string, Node>>(
  `fn (quadPos: vec3<f32>, meteorCfg: vec4<f32>, resInfo: vec4<f32>, timeSec: f32) -> vec4<f32> {
    let totalT = timeSec + meteorCfg.x * 19.37;
    let cycleIdx = floor(totalT / meteorCfg.y);
    let localT = totalT - cycleIdx * meteorCfg.y;
    let life = clamp(localT / max(meteorCfg.z, 0.01), 0.0, 1.0);
    let isLive = select(0.0, 1.0, localT >= 0.0 && localT < meteorCfg.z);
    let pxCss = max(resInfo.w, 0.25);
    let halfW = max(2.5, 3.0 * pxCss);
    return vec4<f32>(quadPos.x * 0.5 + 0.5, quadPos.y * halfW, life, isLive);
  }`,
)

/** Pass 2 片元着色核：渲染流星亮头与指数衰减尾迹。 */
export const wgslMeteorFrag = wgslFn<Record<string, Node>>(
  `fn (mCoord: vec4<f32>, resInfo: vec4<f32>) -> vec3<f32> {
    if (mCoord.w < 0.5) { return vec3<f32>(0.0); }
    let u = mCoord.x;
    let vPx = mCoord.y;
    let life = mCoord.z;
    let pxCss = max(resInfo.w, 0.25);

    let env = sin(life * 3.14159265);
    let headSoft = 1.0 - smoothstep(0.91, 1.0, u);
    let tailCurve = pow(clamp(u, 0.0, 1.0), 2.75);
    let coreW0 = 0.616;
    let coreWEff = sqrt(coreW0 * coreW0 + (1.0 * pxCss) * (1.0 * pxCss));
    let crossCore = exp(-(vPx * vPx) / (coreWEff * coreWEff)) * (coreW0 / coreWEff);
    let absVSmooth = sqrt(vPx * vPx + (0.55 * pxCss) * (0.55 * pxCss));
    let crossHalo = exp(-absVSmooth / max(1.15, 1.1 * pxCss)) * 0.18;

    let headW0 = 0.74;
    let headWEff = sqrt(headW0 * headW0 + (1.0 * pxCss) * (1.0 * pxCss));
    let headDist = (u - 0.91) / 0.055;
    let headSpark = exp(-headDist * headDist) * exp(-(vPx * vPx) / (headWEff * headWEff)) * (headW0 / headWEff) * 0.55;
    let tint = mix(vec3<f32>(0.22, 0.66, 1.0), vec3<f32>(0.94, 0.99, 1.0), pow(u, 1.8));
    return tint * (((tailCurve * headSoft) * (crossCore + crossHalo) + headSpark) * env * 0.38);
  }`,
)

// ── Pass 3: 银蓝细线星轨与单向流光 ──

/** Pass 3 顶点位置核：根据端点星体屏幕坐标与避让截距构造有向星轨连线四边形。 */
export const wgslLineVertPos = wgslFn<Record<string, Node>>(
  `fn (
    coordVec: vec4<f32>,
    endpoints: vec4<f32>,
    lineCfg: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>
  ) -> vec3<f32> {
    let rw = max(resInfo.x, 1.0);
    let rh = max(resInfo.y, 1.0);
    let z = max(viewVec.z, 0.005);

    let ax = endpoints.x * z + viewVec.x;
    let ay = endpoints.y * z + viewVec.y;
    let bx = endpoints.z * z + viewVec.x;
    let by = endpoints.w * z + viewVec.y;
    if (max(ax, bx) < -24.0 || min(ax, bx) > rw + 24.0 || max(ay, by) < -24.0 || min(ay, by) > rh + 24.0) {
      return vec3<f32>(-9999.0, -9999.0, -1.0);
    }
    if (length(vec2<f32>(bx - ax, by - ay)) <= 3.0) {
      return vec3<f32>(-9999.0, -9999.0, -1.0);
    }

    let pts = galLineEndpointsScreen(endpoints, lineCfg, rh, viewVec);
    let dir = (pts.zw - pts.xy) / coordVec.z;
    let perp = vec2<f32>(-dir.y, dir.x);
    let worldXY = mix(pts.xy, pts.zw, coordVec.x) + perp * coordVec.y;
    return vec3<f32>(worldXY.x, worldXY.y, -1.0);
  }`,
  [galLineEndpointsScreen],
)

/** 星轨的纵向进度、法向距离、线段长度与线宽倍率，供顶点和片元着色器共用。 */
export const wgslLineVertCoord = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    endpoints: vec4<f32>,
    lineCfg: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>
  ) -> vec4<f32> {
    let rh = max(resInfo.y, 1.0);
    let pxCss = max(resInfo.w, 0.25);
    let starScale = max(viewVec.w, 0.35);
    let lineScale = 0.88 + 0.08 * starScale;

    let pts = galLineEndpointsScreen(endpoints, lineCfg, rh, viewVec);
    let segLen = max(length(pts.zw - pts.xy), 0.001);
    let halfW = max(3.0 * lineScale, 2.0 * pxCss);
    let t01 = quadPos.x * 0.5 + 0.5;
    let uExt = mix(-pxCss / segLen, 1.0 + pxCss / segLen, t01);
    return vec4<f32>(uExt, quadPos.y * halfW, segLen, lineScale);
  }`,
  [galLineEndpointsScreen],
)

/** Pass 3 片元着色核：按像素覆盖率绘制银蓝细线，流光只改变亮度。 */
export const wgslLineFrag = wgslFn<Record<string, Node>>(
  `fn (
    coordVec: vec4<f32>,
    colA: vec4<f32>,
    colB: vec4<f32>,
    lineCfg: vec4<f32>,
    resInfo: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let u = coordVec.x;
    let vPx = coordVec.y;
    let segLen = coordVec.z;
    let lineScale = max(coordVec.w, 0.35);
    let fromStage = lineCfg.x;
    let jitter = lineCfg.z;
    let pxCss = max(resInfo.w, 0.25);

    if (u < 0.0 || u > 1.0) { return vec3<f32>(0.0); }

    let endSoft = smoothstep(0.0, min(0.13, 2.5 * lineScale / segLen), min(u, 1.0 - u));
    let baseGrad = mix(colA.xyz, colB.xyz, u);
    let trailTint = mix(vec3<f32>(0.59, 0.8, 1.0), baseGrad, 0.22);

    // 线宽采用 CSS 像素。积分像素与线段横截面的交集，亚像素线在斜向和低分屏上保持连续。
    let width = 0.56 * lineScale;
    let coverage = clamp((0.5 * (width + pxCss) - abs(vPx)) / pxCss, 0.0, min(1.0, width / pxCss));
    let core = coverage * (0.53 + 0.47 * coverage);
    let softAura = exp(-vPx * vPx / 1.85);
    var energy = trailTint * (core * 0.87 + softAura * 0.008);

    if (segLen > 7.0 * lineScale) {
      let cycle = fract(timeSec * 0.19 - fromStage * 0.64 - jitter * 2.35);
      let uHead = cycle * 1.34 - 0.045;
      let tailPx = clamp(segLen * 0.24, 6.0 * lineScale, 26.0 * lineScale);
      let behindPx = (uHead - u) * segLen;

      if (behindPx >= -4.5 * lineScale && behindPx <= tailPx) {
        let leading = min(behindPx, 0.0) / (1.48 * lineScale);
        let headFront = exp(-leading * leading);
        let tailNorm = clamp(max(behindPx, 0.0) / tailPx, 0.0, 1.0);
        let tailFade = exp(-tailNorm * 2.7) * (1.0 - tailNorm);
        let spark = headFront * tailFade * (core + 0.045 * softAura);
        energy += vec3<f32>(0.82, 0.94, 1.0) * (spark * 1.14 * sin(u * 3.14159265));
      }
    }
    return energy * endSoft;
  }`,
)

// ── Pass 4: GPU 多实例解析光学衍射恒星 ──

/** Pass 4 顶点位置核：将节点恒星投影至屏幕并按 `galStarBoost` 缩放。 */
export const wgslStarVertPos = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    starWorld: vec4<f32>,
    starState: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>
  ) -> vec3<f32> {
    let rw = max(resInfo.x, 1.0);
    let rh = max(resInfo.y, 1.0);
    let z = max(viewVec.z, 0.005);
    let starScale = max(viewVec.w, 0.35);

    let sx = starWorld.x * z + viewVec.x;
    let sy = starWorld.y * z + viewVec.y;
    let rad = starWorld.z * galStarBoost(starState) * starScale;

    if (sx + rad < -2.0 || sx - rad > rw + 2.0 || sy + rad < -2.0 || sy - rad > rh + 2.0) {
      return vec3<f32>(-9999.0, -9999.0, -0.5);
    }
    return vec3<f32>(sx + quadPos.x * rad, (rh - sy) + quadPos.y * rad, -0.5);
  }`,
  [galStarBoost],
)

/** Pass 4 顶点局部坐标核：传递恒星局部坐标、投影半径与微环间距。 */
export const wgslStarVertLocal = wgslFn<Record<string, Node>>(
  `fn (
    quadPos: vec3<f32>,
    starWorld: vec4<f32>,
    starState: vec4<f32>,
    viewVec: vec4<f32>
  ) -> vec4<f32> {
    let starScale = max(viewVec.w, 0.35);
    let rad = starWorld.z * galStarBoost(starState) * starScale;
    let clearancePx = starWorld.w * starScale;
    return vec4<f32>(quadPos.x, -quadPos.y, rad, clearancePx);
  }`,
  [galStarBoost],
)

/** Pass 4 片元着色核：解析计算恒星内核、十字光学衍射星芒、输入/输出锚点微环与交互光晕。 */
export const wgslStarFrag = wgslFn<Record<string, Node>>(
  `fn (
    starLocal: vec4<f32>,
    glowCol: vec4<f32>,
    tintCol: vec4<f32>,
    starState: vec4<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>,
    timeSec: f32
  ) -> vec3<f32> {
    let nxy = starLocal.xy;
    let r2 = dot(nxy, nxy);
    if (r2 >= 1.0) { return vec3<f32>(0.0); }
    let r = sqrt(r2);
    let quadRadPx = max(starLocal.z, 1.0);
    let clearancePx = starLocal.w;
    let pxCss = max(resInfo.w, 0.25);
    let magnitude = starState.x;
    let roleCode = starState.y;
    let selected = starState.z;
    let phase = starState.w;
    let twinkleSpeed = glowCol.w;
    let starScale = max(viewVec.w, 0.35);

    // 相位与闪烁速度由节点 ID 决定，星芒长度和副瓣强度在缩放与重绘时保持稳定。
    let variation = fract(phase * 9.37 + twinkleSpeed * 4.63);
    let lensScale = mix(1.59, 1.96, variation);
    let pxSn = (lensScale * pxCss) / quadRadPx;
    let spikeMinW = 0.48 * pxSn;
    let axEps = 0.52 * pxSn;
    let isMajor = select(0.0, 1.0, magnitude < 0.5 || roleCode > 0.5);
    let edgeWin = 1.0 - r;
    let smoothWin = edgeWin * edgeWin * (3.0 - 2.0 * edgeWin);
    let breathe = 0.91 + 0.09 * sin(timeSec * twinkleSpeed * 1.5 + phase);

    // 内核与较宽的低亮度色晕分别衰减，使近看有层次、远看仍能分辨独立星点。
    let bloom = mix(0.31, 0.55, isMajor) * exp(-5.2 * r) * breathe;
    let scattering = mix(tintCol.xyz, vec3<f32>(0.043, 0.33, 1.0), 0.4);
    var col = scattering * bloom * (1.0 + 0.19 * selected);
    let snxy = nxy * lensScale;
    let sr2 = dot(snxy, snxy);
    let sr = sqrt(sr2);

    if (sr < 1.0) {
      let sWin = pow(max(0.0, 1.0 - sr2), 1.45);
      let sax = abs(snxy.x);
      let say = abs(snxy.y);
      let theta = atan2(snxy.y, snxy.x);

      let coreSigma0 = mix(0.038, 0.045, isMajor);
      let coreSigmaMin = 0.48 * pxSn;
      let coreSigma = sqrt(coreSigma0 * coreSigma0 + coreSigmaMin * coreSigmaMin);
      let core = exp(-sr2 / (2.0 * coreSigma * coreSigma)) * pow(coreSigma0 / coreSigma, 1.35) * breathe;

      let diaScale0 = mix(0.079, 0.098, isMajor);
      let diaEps = 0.85 * pxSn;
      let saxD = sqrt(sax * sax + diaEps * diaEps);
      let sayD = sqrt(say * say + diaEps * diaEps);
      let astroidSmooth = pow(sqrt(saxD) + sqrt(sayD), 2.0) - 4.0 * diaEps;
      let diaScale = sqrt(diaScale0 * diaScale0 + (0.95 * pxSn) * (0.95 * pxSn));
      let diamond = exp(-astroidSmooth / diaScale) * pow(diaScale0 / diaScale, 0.8) * sWin * breathe;

      let angAtten = smoothstep(2.0 * pxSn, 6.5 * pxSn, sr);
      let rayMod = mix(
        1.0,
        0.84 + 0.18 * sin(theta * 8.0 + timeSec * 1.6 + phase) * cos(theta * 13.0 - timeSec * 1.2),
        angAtten,
      );
      let haloScale0 = mix(0.14, 0.172, isMajor);
      let haloScale = sqrt(haloScale0 * haloScale0 + (0.95 * pxSn) * (0.95 * pxSn));
      let haloNorm = sr / haloScale;
      let corona = (mix(0.22, 0.34, isMajor) * pow(haloScale0 / haloScale, 1.4) / pow(1.0 + haloNorm * haloNorm, 2.15)) * rayMod * sWin;

      let airyBase = mix(0.23, 0.29, variation);
      let airyW0 = 0.019;
      let airyWEff = sqrt(airyW0 * airyW0 + spikeMinW * spikeMinW);
      var airyChromatic = vec3<f32>(0.0);
      if (abs(sr - airyBase) < max(0.085, airyWEff * 3.4)) {
        let airyAmp = mix(0.041, 0.10, isMajor) * pow(airyW0 / airyWEff, 0.78) * sWin * rayMod;
        let dR = (sr - (airyBase - 0.011)) / airyWEff;
        let dG = (sr - airyBase) / airyWEff;
        let dB = (sr - (airyBase + 0.011)) / airyWEff;
        airyChromatic = vec3<f32>(exp(-(dR * dR)), exp(-(dG * dG)), exp(-(dB * dB))) * airyAmp * mix(glowCol.xyz, vec3<f32>(0.65, 0.88, 1.0), 0.4);
      }

      var spike = 0.0;
      let spikeLen = mix(0.78, 0.96, isMajor) * (0.82 + 0.18 * variation);
      let spikeDecay = mix(2.5, 1.98, isMajor);
      let baseW = mix(0.013, 0.019, isMajor);
      let saxS = sqrt(sax * sax + axEps * axEps);
      let sayS = sqrt(say * say + axEps * axEps);
      if (sr < spikeLen) {
        let tx = max(0.0, 1.0 - saxS / (spikeLen * (0.78 + 0.22 * variation)));
        let wx0 = max(0.0045, baseW * pow(tx, 1.85));
        let wxEff = sqrt(wx0 * wx0 + spikeMinW * spikeMinW);
        spike = spike + exp(-saxS * spikeDecay) * tx * exp(-pow(say / wxEff, 2.0)) * pow(wx0 / wxEff, 0.72);

        let ty = max(0.0, 1.0 - sayS / spikeLen);
        let wy0 = max(0.0045, baseW * pow(ty, 1.85));
        let wyEff = sqrt(wy0 * wy0 + spikeMinW * spikeMinW);
        spike = spike + exp(-sayS * spikeDecay) * ty * exp(-pow(sax / wyEff, 2.0)) * pow(wy0 / wyEff, 0.72);
      }

      var diag = 0.0;
      let diagLen = mix(0.42, 0.56, isMajor);
      if (sr < diagLen) {
        let d1 = abs(snxy.x + snxy.y) * 0.70710678;
        let d2 = abs(snxy.x - snxy.y) * 0.70710678;
        let d1S = sqrt(d1 * d1 + axEps * axEps);
        let d2S = sqrt(d2 * d2 + axEps * axEps);
        let td1 = max(0.0, 1.0 - d2S / diagLen);
        let wd10 = max(0.0045, 0.016 * td1 * td1);
        let wd1Eff = sqrt(wd10 * wd10 + spikeMinW * spikeMinW);
        diag = diag + exp(-d2S * 3.9) * td1 * exp(-pow(d1 / wd1Eff, 2.0)) * pow(wd10 / wd1Eff, 0.72);

        let td2 = max(0.0, 1.0 - d1S / diagLen);
        let wd20 = max(0.0045, 0.016 * td2 * td2);
        let wd2Eff = sqrt(wd20 * wd20 + spikeMinW * spikeMinW);
        diag = diag + exp(-d1S * 3.9) * td2 * exp(-pow(d2 / wd2Eff, 2.0)) * pow(wd20 / wd2Eff, 0.72);
      }

      var jwstHex = 0.0;
      if (isMajor > 0.5 && sr < 0.7) {
        let p60a = abs(snxy.x * 0.5 + snxy.y * 0.8660254);
        let a60a = abs(-snxy.x * 0.8660254 + snxy.y * 0.5);
        let a60aS = sqrt(a60a * a60a + axEps * axEps);
        let th1 = max(0.0, 1.0 - a60aS / 0.7);
        let wh10 = max(0.0042, 0.015 * th1 * th1);
        let wh1Eff = sqrt(wh10 * wh10 + spikeMinW * spikeMinW);
        jwstHex = jwstHex + exp(-a60aS * 3.3) * th1 * exp(-pow(p60a / wh1Eff, 2.0)) * pow(wh10 / wh1Eff, 0.72);

        let p60b = abs(snxy.x * 0.5 - snxy.y * 0.8660254);
        let a60b = abs(snxy.x * 0.8660254 + snxy.y * 0.5);
        let a60bS = sqrt(a60b * a60b + axEps * axEps);
        let th2 = max(0.0, 1.0 - a60bS / 0.7);
        let wh20 = max(0.0042, 0.015 * th2 * th2);
        let wh2Eff = sqrt(wh20 * wh20 + spikeMinW * spikeMinW);
        jwstHex = jwstHex + exp(-a60bS * 3.3) * th2 * exp(-pow(p60b / wh2Eff, 2.0)) * pow(wh20 / wh2Eff, 0.72);
      }

      let srSmooth = sqrt(sr2 + axEps * axEps);
      let spikeShimmer = 0.93 + 0.07 * sin(timeSec * 3.0 + srSmooth * 10.0 + phase);
      let secondaries = diag * (0.4 + 0.55 * variation) + jwstHex * (0.9 - 0.64 * variation);
      let totalSpikes = (spike * mix(0.93, 1.18, isMajor) + secondaries) * spikeShimmer;

      let hotWhite = vec3<f32>(1.0, 0.998, 0.986) * (core * 2.66 + diamond * 0.45 + spike * 0.24);
      let midGlow = glowCol.xyz * (diamond * 0.94 + totalSpikes * 1.2 + corona * 1.04);
      let outerTint = tintCol.xyz * (corona * 1.9 + totalSpikes * 0.45);
      col = col + hotWhite + midGlow + outerTint + airyChromatic;
    }

    let rPx = r * quadRadPx;
    let ringW0 = 0.35;
    let ringWEff = sqrt(ringW0 * ringW0 + 0.3 * pxCss * pxCss);
    let ringScale = ringW0 / ringWEff;

    if (selected > 0.5) {
      let thetaScreen = atan2(nxy.y, nxy.x);
      let ringR = clearancePx + 5.0 * starScale;
      let dRing = abs(rPx - ringR);
      let arc = cos(thetaScreen * 4.0);
      let mask = 1.0 - smoothstep(0.46, 0.69, arc);
      let thinRing = exp(-(dRing * dRing) / (ringWEff * ringWEff)) * ringScale;
      let ringCol = mix(glowCol.xyz, vec3<f32>(0.78, 0.94, 1.0), 0.45);
      let rim = thinRing * mask * 0.47;
      let ticks = smoothstep(0.95, 1.0, arc) * exp(-0.48 * dRing * dRing);
      col += ringCol * (rim + ticks * 0.61);
    } else if (roleCode > 0.5) {
      let anchorR = clearancePx + 2.5 * starScale;
      let dAnchor = abs(rPx - anchorR);
      let anchorRing = exp(-(dAnchor * dAnchor) / (ringWEff * ringWEff)) * ringScale * 0.068;
      col = col + glowCol.xyz * anchorRing;
    }

    return col * smoothWin;
  }`,
)
