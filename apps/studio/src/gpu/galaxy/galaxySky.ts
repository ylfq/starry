/**
 * 远景星云只保存连续的气体和暗尘密度。复杂噪声每台设备只烘焙一次，
 * 运行时用三组独立的视差坐标读取同一张线性 RGBA8 纹理。
 */

import { positionGeometry, screenUV, texture, varying, vec3, vec4, wgslFn } from 'three/tsl'
import {
  FunctionNode,
  LinearFilter,
  MeshBasicNodeMaterial,
  RenderTarget,
  RepeatWrapping,
  type Node,
} from 'three/webgpu'
import type { GPUContext } from '../core/GPUContext'
import type { GalaxySharedUniforms } from './galaxyPasses'

const DOMAIN = 'vec2<f32>(2.56, 1.6)'

const skyHash = new FunctionNode(
  `fn skyHash(keys: vec4<u32>) -> vec4<f32> {
    var h = (keys ^ (keys >> vec4<u32>(16u))) * 0x7feb352du;
    h = (h ^ (h >> vec4<u32>(15u))) * 0x846ca68bu;
    return vec4<f32>(h) * (1.0 / 4294967296.0);
  }`,
  [],
  'wgsl',
)

const skyNoise = new FunctionNode(
  `fn skyNoise(p: vec2<f32>) -> f32 {
    let grid = bitcast<vec2<u32>>(vec2<i32>(floor(p)));
    let stride = vec2<u32>(0x1f1f1f1fu, 0xabcd1235u);
    let cell = grid * stride;
    let values = skyHash(vec4<u32>(cell.x + cell.y) + vec4<u32>(0u, stride.x, stride.y, stride.x + stride.y));
    let f = fract(p);
    let t = f * f * (3.0 - 2.0 * f);
    let row = mix(values.xz, values.yw, t.x);
    return mix(row.x, row.y, t.y);
  }`,
  [skyHash],
  'wgsl',
)

const skyCloud = new FunctionNode(
  `fn skyCloud(p: vec2<f32>, octaves: i32) -> f32 {
    var q = p;
    var density = 0.0;
    var weight = 0.5;
    for (var i = 0; i < octaves; i++) {
      density += (skyNoise(q) - 0.5) * weight;
      q = vec2<f32>(1.64 * q.x - 1.23 * q.y, 1.23 * q.x + 1.64 * q.y) + vec2<f32>(17.3, 9.7);
      weight *= 0.56;
    }
    return density;
  }`,
  [skyNoise],
  'wgsl',
)

const nebulaDensity = new FunctionNode(
  `fn nebulaDensity(p: vec2<f32>) -> vec4<f32> {
    let q = p * vec2<f32>(4.8, 6.7) + vec2<f32>(7.38, 3.13);
    let warp = vec2<f32>(skyCloud(q + vec2<f32>(0.002, 0.01), 4), skyCloud(q + vec2<f32>(9.698, 2.39), 4));
    let cloud = skyCloud(q * 1.84 + warp * 1.85, 6);
    let wisps = skyCloud(q * vec2<f32>(4.8, 8.6) + warp * 3.0 + cloud * 1.6, 5);
    let detail = skyCloud(q * 24.0 + warp * 6.0 + wisps * 2.1, 3);
    let lane = p.y - 0.055 + 0.057 * sin(p.x * 6.2 + 0.4) + 0.19 * warp.y + 0.08 * cloud;
    let wide = exp(-lane * lane * 8.0);
    let ridge = exp(-lane * lane * 55.0);
    let gas = smoothstep(-0.34, 0.47, cloud + 0.76 * wisps + 0.43 * warp.x + 0.43 * detail);
    let veil = exp(-abs(lane + 0.09 * wisps + 0.025) * 24.0);
    let depth = smoothstep(-0.44, 0.45, warp.x - warp.y + 0.4 * cloud);
    let haze = 0.6 * depth + 0.4 * wide;
    let light = wide * (0.17 + 0.83 * gas) * (0.45 + 0.55 * ridge) * (0.58 + 0.63 * gas);
    let fibers = pow(gas, 4.5) * ridge;
    let dust = (0.12 * wide + 0.88 * veil) * smoothstep(-0.24, 0.04, warp.x - cloud + 0.4 * wisps);
    // 压缩动态范围，在八位通道中为暗部保留更高精度。
    return vec4<f32>(haze, sqrt(light / 1.21), sqrt(fibers), dust);
  }`,
  [skyCloud],
  'wgsl',
)

const wgslBakeNebula = wgslFn<Record<string, Node>>(
  `fn (uv: vec2<f32>) -> vec4<f32> {
    let period = ${DOMAIN};
    let p = (uv - 0.5) * period;
    // 只在接缝处混合相邻周期，长距离拖拽时没有镜像或跳变。
    let seam = smoothstep(vec2<f32>(0.86), vec2<f32>(1.0), uv);
    var field = nebulaDensity(p);
    if (seam.x > 0.0) {
      field = mix(field, nebulaDensity(p - vec2<f32>(period.x, 0.0)), seam.x);
    }
    if (seam.y > 0.0) {
      var below = nebulaDensity(p - vec2<f32>(0.0, period.y));
      if (seam.x > 0.0) {
        below = mix(below, nebulaDensity(p - period), seam.x);
      }
      field = mix(field, below, seam.y);
    }
    return field;
  }`,
  [nebulaDensity],
)

// 在全屏平面的顶点上计算变换，片元只需插值后的纹理坐标。
const wgslNebulaUv = wgslFn<Record<string, Node>>(
  `fn (
    quad: vec3<f32>,
    resInfo: vec4<f32>,
    viewVec: vec4<f32>,
    band: vec4<f32>,
    timeSec: f32,
    layer: vec3<f32>
  ) -> vec2<f32> {
    let pixel = quad.xy * vec2<f32>(0.5, -0.5) * resInfo.xy;
    let shift = band.xy * viewVec.z + viewVec.xy - 0.5 * resInfo.xy;
    let offset = shift / (1.0 + layer.x * viewVec.z);
    let extent = max(400.0, min(resInfo.x, resInfo.y) * 1.17);
    let sky = (pixel - offset) / (extent * pow(viewVec.z * 5.0, layer.y));
    let p = vec2<f32>(dot(sky, band.zw), dot(sky, vec2<f32>(-band.w, band.z)));
    let drift = vec2<f32>(sin(timeSec * 0.047), sin(timeSec * 0.032)) * layer.z;
    return 0.5 + (p + drift) / ${DOMAIN};
  }`,
)

const wgslGalaxySky = wgslFn<Record<string, Node>>(
  `fn (
    uv: vec2<f32>,
    resInfo: vec4<f32>,
    farField: vec4<f32>,
    midField: vec4<f32>,
    nearField: vec4<f32>
  ) -> vec3<f32> {
    let skyBase = mix(vec3<f32>(0.0016, 0.008, 0.060), vec3<f32>(0.0077, 0.050, 0.30), farField.r);
    let blue = mix(vec3<f32>(0.016, 0.057, 0.37), vec3<f32>(0.013, 0.136, 0.40), farField.r);
    let glow = blue * (1.21 * midField.g * midField.g);
    let fibers = 0.78 * midField.b * midField.b + 0.22 * nearField.b * nearField.b;
    let light = glow + vec3<f32>(0.034, 0.081, 0.14) * fibers;
    let dust = nearField.a;
    let radius = length(uv - 0.5);
    let vignette = (1.0 - 0.68 * smoothstep(0.24, 0.74, radius)) * (0.74 + 0.26 * smoothstep(0.06, 0.32, radius));
    let color = (skyBase * (1.0 - 0.23 * dust) + light * (1.0 - 0.78 * dust)) * vignette;
    let pixel = (uv - 0.5) * resInfo.xy * resInfo.z;
    let noise = fract(52.982 * fract(dot(pixel, vec2<f32>(0.06711, 0.00584)))) - 0.5;
    return color + sqrt(color) * (noise * 0.031);
  }`,
)

export function createGalaxySky(uniforms: GalaxySharedUniforms) {
  // 10 MiB，和窗口尺寸、缩放、DPR 无关。设备重建时重新写入。
  let bakedEpoch = -1
  const cache = new RenderTarget(2048, 1280, {
    depthBuffer: false,
    generateMipmaps: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
  })
  const bake = new MeshBasicNodeMaterial()
  bake.toneMapped = false
  // 直接写出四通道密度，避免不透明材质把暗尘通道强制改成 1。
  bake.fragmentNode = wgslBakeNebula({ uv: screenUV }) as unknown as Node<'vec4'>

  const sampleLayer = (depth: number, zoomPower: number, drift: number) => {
    const uv = wgslNebulaUv({
      quad: positionGeometry,
      resInfo: uniforms.uRes,
      viewVec: uniforms.uView,
      band: uniforms.uBand,
      timeSec: uniforms.uTime,
      layer: vec3(depth, zoomPower, drift),
    }) as unknown as Node<'vec2'>
    return texture(cache.texture, varying(uv))
  }

  const material = new MeshBasicNodeMaterial()
  material.depthTest = false
  material.depthWrite = false
  material.toneMapped = false
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.colorNode = wgslGalaxySky({
    uv: screenUV,
    resInfo: uniforms.uRes,
    farField: sampleLayer(90, 0.06, 0.002),
    midField: sampleLayer(26, 0.12, -0.005),
    nearField: sampleLayer(8, 0.18, 0.009),
  }) as unknown as Node<'vec3'>

  return {
    material,
    prepare(ctx: GPUContext) {
      if (bakedEpoch === ctx.epoch) return
      ctx.renderToTarget(bake, cache)
      bakedEpoch = ctx.epoch
    },
    dispose() {
      material.dispose()
      bake.dispose()
      cache.dispose()
    },
  }
}
