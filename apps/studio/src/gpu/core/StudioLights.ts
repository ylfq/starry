/**
 * 工作室三维预览场景的单一光源定义真源（主光 + 轮廓背光）。
 * 同时由运行时着色器引擎 `MaterialLighting.ts` 与导出的 TSL 代码模板 `TslShadeTemplates.ts` 共享，
 * 确保视窗实时渲染与导出模块在方向、色温与线性辐射强度上 1:1 严格一致。
 */

import { Color, Vector3 } from 'three/webgpu'

/** 单盏工作室定向光的归一化世界方向与线性辐射强度。 */
export interface StudioLightSpec {
  readonly dir: Vector3
  readonly color: Color
}

/** 主键光（暖白前侧主光源）。 */
export const STUDIO_KEY_LIGHT: StudioLightSpec = {
  dir: new Vector3(-3.4, 4.4, 4.2).normalize(),
  color: new Color(0xfffaf2).multiplyScalar(2.1),
}

/** 轮廓背光（冷蓝侧后勾边光源）。 */
export const STUDIO_RIM_LIGHT: StudioLightSpec = {
  dir: new Vector3(3.8, 2.2, -3.6).normalize(),
  color: new Color(0xcbe2ff).multiplyScalar(0.85),
}

/** 工作室双灯组（顺序固定：主光 → 轮廓背光）。 */
export const STUDIO_LIGHTS: readonly [StudioLightSpec, StudioLightSpec] = [STUDIO_KEY_LIGHT, STUDIO_RIM_LIGHT]
