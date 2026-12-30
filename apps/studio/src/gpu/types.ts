/**
 * WebGPU 渲染子系统零依赖公共类型与常量契约（不导入 `three/webgpu` / `three/tsl`）。
 * 供 UI 组件、编辑器状态、文档编解码器与案例库目录直接引用，避免非 GPU 模块拉入 WebGPU 运行时依赖。
 */

/** TSL 表达式求值阶段分类。 */
export type EvalStage = 'fragment' | 'vertex' | 'thumbnail-plane' | 'thumbnail-sphere' | 'compute'

/** 材质预览几何体模式：二维平面或五种三维网格模型（球体、硬边水晶多面体、圆角方块、环结、曲面）。 */
export type PreviewMode = 'plane' | 'sphere' | 'crystal' | 'box' | 'torus' | 'cloth'

/** 判断预览模式是否为三维几何体视窗。 */
export function is3DPreviewMode(mode: PreviewMode): boolean {
  return mode !== 'plane'
}

/** 判断几何体在自动展示与悬停预览时是否适合水平自转（球体、水晶、方块、环结旋转；布面与平面保持正向）。 */
export function isRotatablePreviewMode(mode: PreviewMode): boolean {
  return mode === 'sphere' || mode === 'crystal' || mode === 'box' || mode === 'torus'
}

/** MRT 多渲染目标视窗检视模式（单目标切换或 2×2 四宫格同屏对比）。 */
export type PreviewChannel = 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'quad'

/** MRT 多渲染目标检视模式展示清单。 */
export const PREVIEW_CHANNELS: readonly { readonly id: PreviewChannel; readonly label: string }[] = [
  { id: 'target0', label: 'Target 0 · 主渲染' },
  { id: 'mrt1', label: 'MRT 1 · 附件 1' },
  { id: 'mrt2', label: 'MRT 2 · 附件 2' },
  { id: 'mrt3', label: 'MRT 3 · 附件 3' },
  { id: 'quad', label: 'MRT 2×2 四宫格' },
] as const

/** WebGPU 设备运行状态机。 */
export type GPUStatus = 'initializing' | 'ready' | 'lost' | 'recovering' | 'failed'

/** 支持单张 PNG 导出的 MRT 渲染目标或聚合节点输出通道标识。 */
export type BakeChannel = 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'aggregate'

/** 主预览单帧绘制的触发来源分类。 */
export type MainDrawReason = 'animation' | 'interactive' | 'static'

/** 主预览单帧渲染耗时与尺寸遥测数据（供自适应分辨率控制器消费）。 */
export interface MainFrameMetrics {
  readonly timestamp: number
  readonly cpuMs: number
  /** 请求 `requestAnimationFrame` 到实际进入渲染回调的调度等待时长（ms，不受稀疏输入间隔干扰）。 */
  readonly rafDelayMs: number
  /** 真实估算 GPU/CPU 渲染耗时；当上一帧 WebGPU 队列探针仍在等待完成时为 `null` 以避免低估。 */
  readonly workMs: number | null
  /** 仅在连续动画播放帧间有效；交互/静态按需重绘时恒为 `null`，避免把慢速拖动或滚轮间隔误判为卡顿。 */
  readonly intervalMs: number | null
  readonly reason: MainDrawReason
  readonly width: number
  readonly height: number
  readonly programSwitched: boolean
}

/** 材质预览色调映射算法标识（与 Three.js r187 原生 ToneMapping 常量一一对应）。 */
export type ToneMappingMode = 'none' | 'linear' | 'reinhard' | 'cineon' | 'aces' | 'agx' | 'neutral'

/** 默认色调映射算法（Khronos PBR Neutral，与历史实时预览行为一致）。 */
export const DEFAULT_TONE_MAPPING: ToneMappingMode = 'neutral'

/** 全局曝光最小值、最大值与默认值。 */
export const EXPOSURE_MIN = 0.1
export const EXPOSURE_MAX = 8
export const DEFAULT_EXPOSURE = 1

/** 7 种可选色调映射算法元数据清单。 */
export const TONE_MAPPING_MODES: readonly {
  readonly id: ToneMappingMode
  readonly label: string
  readonly description: string
}[] = [
  { id: 'none', label: '无 (None)', description: '不做色调映射，线性颜色直接截断到 [0, 1]' },
  { id: 'linear', label: 'Linear', description: '仅按曝光倍率线性缩放，保留原始亮度比例' },
  { id: 'reinhard', label: 'Reinhard', description: '经典柔和压缩 x/(1+x)（与旧版导出逐像素一致）' },
  { id: 'cineon', label: 'Cineon', description: '经典电影胶片曲线，较高暗部对比度' },
  { id: 'aces', label: 'ACES Filmic', description: '行业标准电影感高光回卷与饱和度收敛' },
  { id: 'agx', label: 'AgX', description: '现代宽色域高光去饱和，强光下层次更自然' },
  { id: 'neutral', label: 'Neutral', description: 'Khronos PBR 中性映射，最大程度保真基础色相' },
] as const

const TONE_MAPPING_SET = new Set<string>(TONE_MAPPING_MODES.map(m => m.id))

/** 校验给定值是否为受支持的色调映射算法标识。 */
export function isToneMappingMode(value: unknown): value is ToneMappingMode {
  return typeof value === 'string' && TONE_MAPPING_SET.has(value)
}

/** 返回指定色调映射算法的可读名称。 */
export function toneMappingLabel(mode: ToneMappingMode): string {
  return TONE_MAPPING_MODES.find(m => m.id === mode)?.label ?? 'Neutral'
}

/** 将曝光值规整到合法区间 [0.1, 8]。 */
export function clampExposure(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EXPOSURE
  return Math.max(EXPOSURE_MIN, Math.min(EXPOSURE_MAX, value))
}

/** 主预览相机与照明视图选项。 */
export interface MainViewConfig {
  pitch?: number
  zoom?: number
  exposure?: number
  toneMapping?: ToneMappingMode
  envIntensity?: number
  /** 为真时标记本次配置变更来自用户主动交互（如三维拖拽、滚轮缩放），用于自适应分辨率性能采样分类。 */
  interactive?: boolean
}

/** 三维轨道相机与环境绘制参数。 */
export interface SurfaceDrawOptions {
  pitch?: number
  zoom?: number
  exposure?: number
  toneMapping?: ToneMappingMode
  /** 场景环境贴图强度倍率（默认 1.0，同时作用于 PMREM IBL 采样与 3D 视窗 HDR 背景亮度）。 */
  envIntensity?: number
  /** 为真时启用 3D PBR 透视场景与 HDR IBL 环境贴图；否则沿用正交场景。 */
  pbrScene?: boolean
}

/** 存盘于 `DocumentState.assets` 中的单张用户导入或模型提取位图元数据记录（大体积二进制载荷由 `AssetBlobStore` 托管）。 */
export interface TextureAssetRecord {
  name: string
  width?: number | undefined
  height?: number | undefined
  /** 可选：用于二维纹理数组或体纹理切片的层数提示（省略时按纵横比或网格自动切分）。 */
  layers?: number | undefined
  /** 可选：上传 GPU 时是否垂直翻转图像 Y 轴（常规图片默认 `true`；glTF/GLB 模型内置贴图遵循左上角 UV 原点为 `false`）。 */
  flipY?: boolean | undefined
  /** 内容修订号（替换同 ID 资源时递增触发重新解码）。 */
  rev?: number | undefined
  /** 上传瞬态二进制对象（写入文档状态时自动剥离存入 `AssetBlobStore`）。 */
  blob?: Blob | undefined
  /** 仅在导入/导出 `.starry.json` 跨设备归档时携带；内存与撤销栈中不保存。 */
  dataUrl?: string | undefined
}

/** 单条内置程序化测试纹理元数据。 */
export interface BuiltinTextureAssetOption {
  readonly id: string
  readonly label: string
  readonly kind: 'texture2d' | 'textureCube' | 'texture3d' | 'texture2dArray'
}

/** 内置零网络依赖的二维程序化测试贴图选项清单（`texture_2d<f32>`）。 */
export const BUILTIN_TEXTURE_ASSETS: readonly BuiltinTextureAssetOption[] = [
  { id: 'builtin:checker', label: '内置 · UV 诊断棋盘格', kind: 'texture2d' },
  { id: 'builtin:grid', label: '内置 · PBR 标尺网格', kind: 'texture2d' },
  { id: 'builtin:brushed', label: '内置 · 金属拉丝纹', kind: 'texture2d' },
  { id: 'builtin:weave', label: '内置 · 碳纤经纬编织', kind: 'texture2d' },
] as const

/** 内置零网络依赖的立方体程序化环境贴图选项清单（`texture_cube<f32>`）。 */
export const BUILTIN_CUBE_TEXTURE_ASSETS: readonly BuiltinTextureAssetOption[] = [
  { id: 'builtin:cube:studio', label: '内置 · 棚拍柔光箱', kind: 'textureCube' },
  { id: 'builtin:cube:sunset', label: '内置 · 落日晴空', kind: 'textureCube' },
  { id: 'builtin:cube:grid', label: '内置 · 六面坐标诊断盒', kind: 'textureCube' },
] as const

/** 内置零网络依赖的三维体程序化纹理选项清单（`texture_3d<f32>`）。 */
export const BUILTIN_3D_TEXTURE_ASSETS: readonly BuiltinTextureAssetOption[] = [
  { id: 'builtin:3d:clouds', label: '内置 · 3D 体积云噪声', kind: 'texture3d' },
  { id: 'builtin:3d:cells', label: '内置 · 3D 蜂窝晶胞', kind: 'texture3d' },
  { id: 'builtin:3d:lut', label: '内置 · 3D RGB 色彩立方', kind: 'texture3d' },
] as const

/** 内置零网络依赖的二维纹理数组程序化选项清单（`texture_2d_array<f32>`）。 */
export const BUILTIN_ARRAY_TEXTURE_ASSETS: readonly BuiltinTextureAssetOption[] = [
  { id: 'builtin:array:materials', label: '内置 · 4 层材质图集', kind: 'texture2dArray' },
  { id: 'builtin:array:shapes', label: '内置 · 4 层几何贴花', kind: 'texture2dArray' },
] as const

/** 全量内置程序化纹理选项清单（覆盖 2D / 立方体 / 3D / 2D 数组）。 */
export const ALL_BUILTIN_TEXTURE_ASSETS: readonly BuiltinTextureAssetOption[] = [
  ...BUILTIN_TEXTURE_ASSETS,
  ...BUILTIN_CUBE_TEXTURE_ASSETS,
  ...BUILTIN_3D_TEXTURE_ASSETS,
  ...BUILTIN_ARRAY_TEXTURE_ASSETS,
] as const

/** 按纹理类型返回对应的内置程序化测试纹理清单。 */
export function builtinTextureAssetsFor(
  kind: 'texture2d' | 'textureCube' | 'texture3d' | 'texture2dArray',
): readonly BuiltinTextureAssetOption[] {
  switch (kind) {
    case 'textureCube':
      return BUILTIN_CUBE_TEXTURE_ASSETS
    case 'texture3d':
      return BUILTIN_3D_TEXTURE_ASSETS
    case 'texture2dArray':
      return BUILTIN_ARRAY_TEXTURE_ASSETS
    default:
      return BUILTIN_TEXTURE_ASSETS
  }
}

/** 节点缩略图物理像素边长上限（与 WebGPU 4× MSAA 及 `useGPUThumbnails` 统一约束）。 */
export const MAX_THUMBNAIL_PIXEL_SIZE = 200
