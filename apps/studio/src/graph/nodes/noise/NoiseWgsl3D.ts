/**
 * 3D 原生 WGSL 噪声辅助函数集合（白噪声、值噪声、梯度、柏林、单纯形与细胞噪声）。
 */

import { hash31Helper, hash33Helper, pcgHelper, quintic3Helper, wgslHelper } from './NoiseWgslPrimitives'

/** 3D 白噪声：基于三维坐标与种子位模式做级联 PCG 哈希，映射到 [0, 1)。 */
export const white3Helper = wgslHelper(
  `fn starryWhite3(p: vec3<f32>, seed: f32) -> f32 {
  let u = bitcast<vec3<u32>>(p + vec3<f32>(0.0));
  let s = bitcast<u32>(seed + 0.0);
  let h = starryPcg(starryPcg(u.x ^ starryPcg(u.y ^ starryPcg(u.z))) ^ s);
  return f32(h) * (1.0 / 4294967296.0);
}`,
  [pcgHelper],
)

/** 3D 值噪声：对晶格八顶点随机标量执行五次缓动三线性插值。 */
export const value3Helper = wgslHelper(
  `fn starryValue3(p: vec3<f32>, seed: f32) -> f32 {
  let i = floor(p);
  let f = starryQuintic3(fract(p));
  let n000 = starryHash31(i, seed);
  let n100 = starryHash31(i + vec3<f32>(1.0, 0.0, 0.0), seed);
  let n010 = starryHash31(i + vec3<f32>(0.0, 1.0, 0.0), seed);
  let n110 = starryHash31(i + vec3<f32>(1.0, 1.0, 0.0), seed);
  let n001 = starryHash31(i + vec3<f32>(0.0, 0.0, 1.0), seed);
  let n101 = starryHash31(i + vec3<f32>(1.0, 0.0, 1.0), seed);
  let n011 = starryHash31(i + vec3<f32>(0.0, 1.0, 1.0), seed);
  let n111 = starryHash31(i + vec3<f32>(1.0, 1.0, 1.0), seed);
  let nx00 = mix(n000, n100, f.x);
  let nx10 = mix(n010, n110, f.x);
  let nx01 = mix(n001, n101, f.x);
  let nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}`,
  [hash31Helper, quintic3Helper],
)

/** 3D 伪随机归一化梯度点积，供三维柏林与单纯形噪声共用。 */
export const grad3Helper = wgslHelper(
  `fn starryGrad3(cell: vec3<f32>, offset: vec3<f32>, seed: f32) -> f32 {
  let v = starryHash33(cell, seed) * 2.0 - vec3<f32>(1.0);
  return dot(normalize(v + vec3<f32>(1e-5)), offset);
}`,
  [hash33Helper],
)

/** 3D 柏林噪声：对八顶点梯度点积执行五次缓动三线性插值并归一化至近似 [-1, 1]。 */
export const perlin3Helper = wgslHelper(
  `fn starryPerlin3(p: vec3<f32>, seed: f32) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = starryQuintic3(f);
  let n000 = starryGrad3(i, f, seed);
  let n100 = starryGrad3(i + vec3<f32>(1.0, 0.0, 0.0), f - vec3<f32>(1.0, 0.0, 0.0), seed);
  let n010 = starryGrad3(i + vec3<f32>(0.0, 1.0, 0.0), f - vec3<f32>(0.0, 1.0, 0.0), seed);
  let n110 = starryGrad3(i + vec3<f32>(1.0, 1.0, 0.0), f - vec3<f32>(1.0, 1.0, 0.0), seed);
  let n001 = starryGrad3(i + vec3<f32>(0.0, 0.0, 1.0), f - vec3<f32>(0.0, 0.0, 1.0), seed);
  let n101 = starryGrad3(i + vec3<f32>(1.0, 0.0, 1.0), f - vec3<f32>(1.0, 0.0, 1.0), seed);
  let n011 = starryGrad3(i + vec3<f32>(0.0, 1.0, 1.0), f - vec3<f32>(0.0, 1.0, 1.0), seed);
  let n111 = starryGrad3(i + vec3<f32>(1.0, 1.0, 1.0), f - vec3<f32>(1.0, 1.0, 1.0), seed);
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z) * 1.15;
}`,
  [quintic3Helper, grad3Helper],
)

/** 3D 单纯形噪声：通过 F3=1/3 与 G3=1/6 斜切定位四面体四顶点，累加四次衰减径向核贡献。 */
export const simplex3Helper = wgslHelper(
  `fn starrySimplex3(p: vec3<f32>, seed: f32) -> f32 {
  let F3 = 0.3333333333333333;
  let G3 = 0.16666666666666666;
  let s = (p.x + p.y + p.z) * F3;
  let i = floor(p + vec3<f32>(s));
  let t = (i.x + i.y + i.z) * G3;
  let x0 = p - (i - vec3<f32>(t));
  let g = step(x0.yzx, x0.xyz);
  let l = vec3<f32>(1.0) - g;
  let i1 = min(g.xyz, l.zxy);
  let i2 = max(g.xyz, l.zxy);
  let x1 = x0 - i1 + vec3<f32>(G3);
  let x2 = x0 - i2 + vec3<f32>(2.0 * G3);
  let x3 = x0 - vec3<f32>(1.0 - 3.0 * G3);
  let w = max(vec4<f32>(0.6) - vec4<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f32>(0.0));
  let m = (w * w) * (w * w);
  let n = vec4<f32>(
    starryGrad3(i, x0, seed),
    starryGrad3(i + i1, x1, seed),
    starryGrad3(i + i2, x2, seed),
    starryGrad3(i + vec3<f32>(1.0), x3, seed)
  );
  return 32.0 * dot(m, n);
}`,
  [grad3Helper],
)

/** 3D Voronoi 细胞噪声：遍历 3×3×3 邻域返回 `(F1 最近距离, F2 次近距离, 最近晶胞随机 ID)`。 */
export const voronoi3Helper = wgslHelper(
  `fn starryVoronoi3(p: vec3<f32>, jitter: f32, seed: f32) -> vec3<f32> {
  let i = floor(p);
  let f = fract(p);
  let j = clamp(jitter, 0.0, 1.0);
  var d1 = 8.0;
  var d2 = 8.0;
  var cellId = 0.0;
  for (var z: i32 = -1; z <= 1; z = z + 1) {
    for (var y: i32 = -1; y <= 1; y = y + 1) {
      for (var x: i32 = -1; x <= 1; x = x + 1) {
        let g = vec3<f32>(f32(x), f32(y), f32(z));
        let cell = i + g;
        let o = vec3<f32>(0.5) + (starryHash33(cell, seed) - vec3<f32>(0.5)) * j;
        let d = g + o - f;
        let dist2 = dot(d, d);
        if (dist2 < d1) {
          d2 = d1;
          d1 = dist2;
          cellId = starryHash31(cell, seed + 17.3);
        } else if (dist2 < d2) {
          d2 = dist2;
        }
      }
    }
  }
  return vec3<f32>(sqrt(d1), sqrt(d2), cellId);
}`,
  [hash31Helper, hash33Helper],
)
