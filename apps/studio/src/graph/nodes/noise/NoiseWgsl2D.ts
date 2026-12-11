/**
 * 2D 原生 WGSL 噪声辅助函数集合（白噪声、值噪声、梯度、柏林、单纯形与细胞噪声）。
 */

import { hash21Helper, hash22Helper, pcgHelper, quintic2Helper, wgslHelper } from './NoiseWgslPrimitives'

/** 2D 白噪声：基于坐标与种子的位模式做 PCG 哈希，映射到 [0, 1)。 */
export const white2Helper = wgslHelper(
  `fn starryWhite2(p: vec2<f32>, seed: f32) -> f32 {
  let u = bitcast<vec2<u32>>(p + vec2<f32>(0.0));
  let s = bitcast<u32>(seed + 0.0);
  let h = starryPcg(starryPcg(u.x ^ starryPcg(u.y)) ^ s);
  return f32(h) * (1.0 / 4294967296.0);
}`,
  [pcgHelper],
)

/** 2D 值噪声：对晶格四角随机标量执行五次缓动双线性插值。 */
export const value2Helper = wgslHelper(
  `fn starryValue2(p: vec2<f32>, seed: f32) -> f32 {
  let i = floor(p);
  let f = starryQuintic2(fract(p));
  let a = starryHash21(i, seed);
  let b = starryHash21(i + vec2<f32>(1.0, 0.0), seed);
  let c = starryHash21(i + vec2<f32>(0.0, 1.0), seed);
  let d = starryHash21(i + vec2<f32>(1.0, 1.0), seed);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`,
  [hash21Helper, quintic2Helper],
)

/** 2D 伪随机单位梯度点积，供柏林与单纯形噪声共用。 */
export const grad2Helper = wgslHelper(
  `fn starryGrad2(cell: vec2<f32>, offset: vec2<f32>, seed: f32) -> f32 {
  let a = 6.28318530718 * starryHash21(cell, seed);
  return dot(vec2<f32>(cos(a), sin(a)), offset);
}`,
  [hash21Helper],
)

/** 2D 柏林噪声：对四角梯度点积执行五次缓动插值并按 √2 缩放至近似 [-1, 1]。 */
export const perlin2Helper = wgslHelper(
  `fn starryPerlin2(p: vec2<f32>, seed: f32) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = starryQuintic2(f);
  let n00 = starryGrad2(i, f, seed);
  let n10 = starryGrad2(i + vec2<f32>(1.0, 0.0), f - vec2<f32>(1.0, 0.0), seed);
  let n01 = starryGrad2(i + vec2<f32>(0.0, 1.0), f - vec2<f32>(0.0, 1.0), seed);
  let n11 = starryGrad2(i + vec2<f32>(1.0, 1.0), f - vec2<f32>(1.0, 1.0), seed);
  return mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y) * 1.41421356;
}`,
  [quintic2Helper, grad2Helper],
)

/** 2D 单纯形噪声：通过斜切因子 F2=(√3-1)/2 与逆因子 G2=(3-√3)/6 在三角晶格上累加三顶点核权重。 */
export const simplex2Helper = wgslHelper(
  `fn starrySimplex2(p: vec2<f32>, seed: f32) -> f32 {
  let F2 = 0.3660254037844386;
  let G2 = 0.21132486540518713;
  let s = (p.x + p.y) * F2;
  let i = floor(p + vec2<f32>(s));
  let t = (i.x + i.y) * G2;
  let x0 = p - (i - vec2<f32>(t));
  let i1 = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);
  let x1 = x0 - i1 + vec2<f32>(G2);
  let x2 = x0 - vec2<f32>(1.0 - 2.0 * G2);
  let w0 = max(0.5 - dot(x0, x0), 0.0);
  let w1 = max(0.5 - dot(x1, x1), 0.0);
  let w2 = max(0.5 - dot(x2, x2), 0.0);
  let m0 = (w0 * w0) * (w0 * w0);
  let m1 = (w1 * w1) * (w1 * w1);
  let m2 = (w2 * w2) * (w2 * w2);
  let n = m0 * starryGrad2(i, x0, seed) + m1 * starryGrad2(i + i1, x1, seed) + m2 * starryGrad2(i + vec2<f32>(1.0), x2, seed);
  return 70.0 * n;
}`,
  [grad2Helper],
)

/** 2D Voronoi 细胞噪声：遍历 3×3 邻域返回 `(F1 最近距离, F2 次近距离, 最近晶胞随机 ID)`。 */
export const voronoi2Helper = wgslHelper(
  `fn starryVoronoi2(p: vec2<f32>, jitter: f32, seed: f32) -> vec3<f32> {
  let i = floor(p);
  let f = fract(p);
  let j = clamp(jitter, 0.0, 1.0);
  var d1 = 8.0;
  var d2 = 8.0;
  var cellId = 0.0;
  for (var y: i32 = -1; y <= 1; y = y + 1) {
    for (var x: i32 = -1; x <= 1; x = x + 1) {
      let g = vec2<f32>(f32(x), f32(y));
      let cell = i + g;
      let o = vec2<f32>(0.5) + (starryHash22(cell, seed) - vec2<f32>(0.5)) * j;
      let d = g + o - f;
      let dist2 = dot(d, d);
      if (dist2 < d1) {
        d2 = d1;
        d1 = dist2;
        cellId = starryHash21(cell, seed + 17.3);
      } else if (dist2 < d2) {
        d2 = dist2;
      }
    }
  }
  return vec3<f32>(sqrt(d1), sqrt(d2), cellId);
}`,
  [hash21Helper, hash22Helper],
)
