/**
 * 噪声节点共享的底层 WGSL 哈希与五次平滑插值原语。
 * 每个辅助函数编译为独立的 Three.js `FunctionNode`，由编译器按依赖 DAG 自动去重注册。
 */

import type { WgslHelper } from '../../../math'

/** 构造 WGSL 辅助函数描述符（附带上游依赖列表）。 */
export const wgslHelper = (code: string, includes?: readonly WgslHelper[]): WgslHelper => ({
  code,
  ...(includes?.length ? { includes } : {}),
})

/** 32 位 PCG 伪随机置换哈希，供 2D/3D 白噪声使用。 */
export const pcgHelper = wgslHelper(`fn starryPcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}`)

/** 2D → 1D 无三角函数浮点伪随机哈希（返回 [0, 1)）。 */
export const hash21Helper = wgslHelper(`fn starryHash21(p: vec2<f32>, seed: f32) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1030) + vec2<f32>(seed * 0.1731, seed * 0.2973));
  q = q + vec2<f32>(dot(q, q.yx + vec2<f32>(33.33)));
  return fract((q.x + q.y) * q.x);
}`)

/** 2D → 2D 浮点伪随机哈希，供 2D Voronoi 网格特征点偏移使用。 */
export const hash22Helper = wgslHelper(`fn starryHash22(p: vec2<f32>, seed: f32) -> vec2<f32> {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * vec3<f32>(0.1031, 0.1030, 0.0973) + vec3<f32>(seed * 0.1731, seed * 0.2973, seed * 0.1193));
  p3 = p3 + vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
  return fract((p3.xx + p3.yz) * p3.zy);
}`)

/** 2D 五次 Hermite 缓动曲线 `6t^5 - 15t^4 + 10t^3`，保证二阶导数在晶格边界连续为零。 */
export const quintic2Helper = wgslHelper(`fn starryQuintic2(t: vec2<f32>) -> vec2<f32> {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}`)

/** 3D → 1D 无三角函数浮点伪随机哈希（返回 [0, 1)）。 */
export const hash31Helper = wgslHelper(`fn starryHash31(p: vec3<f32>, seed: f32) -> f32 {
  var q = fract(p * 0.1031 + vec3<f32>(seed * 0.1731, seed * 0.2973, seed * 0.1193));
  q = q + vec3<f32>(dot(q, q.zyx + vec3<f32>(31.32)));
  return fract((q.x + q.y) * q.z);
}`)

/** 3D → 3D 浮点伪随机哈希，供 3D 梯度向量与 3D Voronoi 特征点生成使用。 */
export const hash33Helper = wgslHelper(`fn starryHash33(p: vec3<f32>, seed: f32) -> vec3<f32> {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973) + vec3<f32>(seed * 0.1731, seed * 0.2973, seed * 0.1193));
  q = q + vec3<f32>(dot(q, q.yxz + vec3<f32>(33.33)));
  return fract((q.xxy + q.yxx) * q.zyx);
}`)

/** 3D 五次 Hermite 缓动曲线 `6t^5 - 15t^4 + 10t^3`。 */
export const quintic3Helper = wgslHelper(`fn starryQuintic3(t: vec3<f32>) -> vec3<f32> {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}`)
