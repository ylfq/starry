/**
 * 预览视窗与导出弹窗共享的分辨率与三维几何体规格表。
 * 统一右侧材质视窗、聚合运算视窗、案例沉浸预览弹窗与导出弹窗的可选项与中文命名，避免多处硬编码失步。
 */

import type { PreviewMode } from '../../gpu/types'

/** 单个预览几何体选项定义。 */
export interface PreviewShapeChoice {
  readonly id: PreviewMode
  /** 对应 `Icon.vue` 的图标名称。 */
  readonly icon: string
  /** 窄视窗分段条使用的紧凑单字/双字标签。 */
  readonly shortLabel: string
  /** 宽屏弹窗分段条使用的标准中文标签。 */
  readonly label: string
  /** 鼠标悬停说明文案。 */
  readonly title: string
}

/** 预览与离屏烘焙支持的方形/固定目标像素分辨率档位。 */
export const PREVIEW_RESOLUTIONS = [256, 512, 1024, 2048] as const

/** 固定像素分辨率档位联合类型。 */
export type FixedPreviewResolution = (typeof PREVIEW_RESOLUTIONS)[number]

/** 自适应分辨率模式标识符。 */
export const ADAPTIVE_RESOLUTION_VALUE = 'auto' as const

/** 实时输出预览分辨率配置：`'auto'` 表示视窗与性能双自适应，数值表示锁定长边像素目标。 */
export type PreviewResolutionSetting = typeof ADAPTIVE_RESOLUTION_VALUE | FixedPreviewResolution

/** 判断给定值是否为受支持的固定像素分辨率档位。 */
export function isFixedPreviewResolution(value: unknown): value is FixedPreviewResolution {
  return typeof value === 'number' && (PREVIEW_RESOLUTIONS as readonly number[]).includes(value)
}

/** 判断给定值是否为合法的实时预览分辨率配置。 */
export function isPreviewResolutionSetting(value: unknown): value is PreviewResolutionSetting {
  return value === ADAPTIVE_RESOLUTION_VALUE || isFixedPreviewResolution(value)
}

/** 3D 材质着色器模式下的全部预览几何体选项。 */
export const PBR_SHAPE_CHOICES: readonly PreviewShapeChoice[] = [
  { id: 'sphere', icon: 'sphere', shortLabel: '球', label: '球体', title: '光滑球体' },
  { id: 'crystal', icon: 'crystal', shortLabel: '晶', label: '水晶', title: '硬边多切面水晶' },
  { id: 'box', icon: 'box', shortLabel: '盒', label: '方块', title: '倒角立方体' },
  { id: 'torus', icon: 'torus', shortLabel: '环', label: '环结', title: '扭结圆环' },
  { id: 'cloth', icon: 'cloth', shortLabel: '面', label: '布面', title: '倾斜曲面' },
  { id: 'plane', icon: 'plane', shortLabel: 'UV', label: '平面', title: '2D UV 平面' },
] as const

const VALID_PREVIEW_MODES = new Set<string>(PBR_SHAPE_CHOICES.map(shape => shape.id))

/** 类型守卫：判断未知值是否为受支持的预览几何体模式。 */
export function isPreviewMode(value: unknown): value is PreviewMode {
  return typeof value === 'string' && VALID_PREVIEW_MODES.has(value)
}

/** 自定义聚合节点独立预览模式下的几何体选项。 */
export const AGGREGATE_SHAPE_CHOICES: readonly PreviewShapeChoice[] = [
  { id: 'plane', icon: 'plane', shortLabel: '平面', label: '平面', title: '2D 平面求值视窗' },
  { id: 'sphere', icon: 'sphere', shortLabel: '球体', label: '球体', title: '3D 球体映射视窗' },
] as const
