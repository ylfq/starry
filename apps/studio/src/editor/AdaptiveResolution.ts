/**
 * 渲染输出实时预览自适应分辨率计算与动态性能缩放控制器。
 *
 * 结合视窗物理尺寸/DPR 超采样（SSAA）与无抖动性能反馈：
 * - `'auto'` 模式下在合理像素预算内按最高 2× 物理像素（2×2 SSAA）计算基准分辨率，
 *   有效压制程序化片元着色器内部锯齿、高光锯齿及 HDR 轮廓阶梯；
 * - 交互（旋转/缩放/调参）期间不以稀疏输入间隔作为帧率依据，仅在持续真实 GPU/CPU 过载时单向降档（只降不升），
 *   彻底杜绝视角操作过程中的分辨率来回抖动，操作停止后统一恢复满清超采样分辨率。
 */

import type { MainDrawReason } from '../gpu'
import { ADAPTIVE_RESOLUTION_VALUE, type PreviewResolutionSetting } from './PreviewShapes'

/** 动态分辨率离散缩放档位（1/8 步进，兼顾清晰度过渡平滑与减少交换链频繁重建）。 */
export const ADAPTIVE_SCALE_STEPS = [0.5, 0.625, 0.75, 0.875, 1] as const

/** 自适应模式相对物理像素的理想线性超采样倍率（2× 对应精确硬件 2×2 双线性盒滤波 SSAA）。 */
export const AUTO_SSAA_FACTOR = 2
/** 自适应模式允许的最大等效 CSS 像素倍率（1x/1.5x 屏享完整 2× SSAA，2x Retina 屏保持 1.5× SSAA 兼顾显存）。 */
export const AUTO_MAX_EFFECTIVE_DPR = 3
/** 自适应模式单边物理像素上限。 */
export const AUTO_MAX_EDGE = 2048
/** 自适应模式总物理像素预算（兼顾 2× SSAA 抗锯齿与 4×MSAA 显存占用）。 */
export const AUTO_MAX_PIXELS = 3_200_000
/** 动态降采样时保留的最小短边物理像素（容器本身更小时服从容器）。 */
export const MIN_ADAPTIVE_EDGE = 64
/** 交互或参数调节完全停止后恢复满清超采样分辨率的静置等待时长（ms）。 */
export const ADAPTIVE_IDLE_SETTLE_MS = 300

const STEP_DOWN_COOLDOWN_MS = 360
const STEP_UP_COOLDOWN_MS = 1200

/** 当前分辨率决策来源。 */
export type AdaptiveScaleReason = 'fixed' | 'viewport' | 'interactive' | 'performance'

/** 当前主预览画布的实际渲染分辨率与自适应状态快照。 */
export interface PreviewResolutionMetrics {
  /** 实际提交给 WebGPU 的物理渲染宽度（px）。 */
  readonly width: number
  /** 实际提交给 WebGPU 的物理渲染高度（px）。 */
  readonly height: number
  /** 满清（100%）目标宽度（px）。 */
  readonly baseWidth: number
  /** 满清（100%）目标高度（px）。 */
  readonly baseHeight: number
  /** 预览容器当前 CSS 宽度。 */
  readonly cssWidth: number
  /** 预览容器当前 CSS 高度。 */
  readonly cssHeight: number
  /** 实际参与计算的设备像素比。 */
  readonly dpr: number
  /** 实际渲染像素相对物理屏幕像素的线性超采样倍率（`> 1` 表示已启用 SSAA 超采样）。 */
  readonly ssaaRatio: number
  /** 当前动态缩放倍率（固定模式或满清时为 `1`，动态降采样时在 `[0.5, 1)`）。 */
  readonly scale: number
  /** 当前是否处于动态降采样状态。 */
  readonly isScaledDown: boolean
  /** 当前分辨率决策来源。 */
  readonly reason: AdaptiveScaleReason
}

/** 帧性能观测样本输入。 */
export interface AdaptiveFrameSample {
  readonly now: number
  readonly cpuMs: number
  readonly rafDelayMs: number
  readonly workMs: number | null
  readonly intervalMs: number | null
  readonly reason: MainDrawReason
  readonly programSwitched: boolean
  readonly playing: boolean
}

/** 将目标物理边长对齐至偶数像素，降低 WebGPU MSAA 解析与亚像素边缘抖动。 */
function snapEvenPixel(raw: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, raw))
  if (clamped < 2) return 1
  const snapped = Math.round(clamped / 2) * 2
  return Math.max(min, Math.min(max, snapped || 2))
}

/**
 * 根据预览容器 CSS 尺寸、屏幕 DPR 与当前分辨率设置计算 100% 满清基准物理像素尺寸：
 * - `'auto'`：以物理像素的 2× 线性超采样（SSAA）为目标，受 `AUTO_MAX_EFFECTIVE_DPR`、`AUTO_MAX_PIXELS` 与 `AUTO_MAX_EDGE` 约束；
 * - 固定数值档位（`256 | 512 | 1024 | 2048`）：按容器宽高比将长边锁定至所选像素尺寸。
 */
export function computeBasePreviewSize(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  setting: PreviewResolutionSetting,
): { width: number; height: number; effectiveDpr: number; ssaaRatio: number } {
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth <= 0 || cssHeight <= 0) {
    return { width: 1, height: 1, effectiveDpr: 1, ssaaRatio: 1 }
  }

  const safeDpr = Math.max(1, Number.isFinite(dpr) && dpr > 0 ? dpr : 1)
  if (setting === ADAPTIVE_RESOLUTION_VALUE) {
    const ssaaTargetDpr = Math.min(safeDpr * AUTO_SSAA_FACTOR, AUTO_MAX_EFFECTIVE_DPR)
    const areaDpr = Math.sqrt(AUTO_MAX_PIXELS / Math.max(1, cssWidth * cssHeight))
    const edgeDpr = AUTO_MAX_EDGE / Math.max(cssWidth, cssHeight)
    const effectiveDpr = Math.max(0.5, Math.min(ssaaTargetDpr, areaDpr, edgeDpr))
    const width = snapEvenPixel(cssWidth * effectiveDpr, 1, AUTO_MAX_EDGE)
    const height = snapEvenPixel(cssHeight * effectiveDpr, 1, AUTO_MAX_EDGE)
    return {
      width,
      height,
      effectiveDpr,
      ssaaRatio: width / Math.max(1, cssWidth * safeDpr),
    }
  }

  const maxCss = Math.max(cssWidth, cssHeight)
  const ratio = setting / maxCss
  const width = cssWidth >= cssHeight ? setting : Math.max(1, Math.round(cssWidth * ratio))
  const height = cssHeight >= cssWidth ? setting : Math.max(1, Math.round(cssHeight * ratio))
  return {
    width,
    height,
    effectiveDpr: width / cssWidth,
    ssaaRatio: width / Math.max(1, cssWidth * safeDpr),
  }
}

/** 将动态缩放倍率应用于满清基准像素尺寸，保持宽高比并防止极小视窗过度模糊。 */
export function applyDynamicResolutionScale(
  baseWidth: number,
  baseHeight: number,
  scale: number,
): { width: number; height: number; appliedScale: number } {
  const bw = Math.max(1, Math.round(baseWidth))
  const bh = Math.max(1, Math.round(baseHeight))
  if (scale >= 0.999) {
    return { width: bw, height: bh, appliedScale: 1 }
  }

  const minScaleX = Math.min(1, MIN_ADAPTIVE_EDGE / bw)
  const minScaleY = Math.min(1, MIN_ADAPTIVE_EDGE / bh)
  const clampedScale = Math.max(scale, Math.max(minScaleX, minScaleY))
  if (clampedScale >= 0.999) {
    return { width: bw, height: bh, appliedScale: 1 }
  }

  const width = snapEvenPixel(bw * clampedScale, 1, bw)
  const height = snapEvenPixel(bh * clampedScale, 1, bh)
  return {
    width,
    height,
    appliedScale: Math.min(1, Math.max(width / bw, height / bh)),
  }
}

/**
 * 无抖动实时预览动态性能分辨率缩放状态机。
 * - 交互期间采取单向锁定策略（只降不升），彻底避免旋转/缩放中途分辨率反复跳动；
 * - 结合主线程提交耗时、`rAF` 调度排队延迟与高容限 GPU 队列耗时，过滤 VSync 抖动与稀疏输入间隔误判。
 */
export class AdaptiveResolutionController {
  private scaleIndex = ADAPTIVE_SCALE_STEPS.length - 1
  private currentReason: AdaptiveScaleReason = 'viewport'
  private emaWorkMs = 0
  private hasWorkSample = false
  private overBudgetStreak = 0
  private underBudgetStreak = 0
  private lastStepDownMs = 0
  private lastStepUpMs = 0
  private interacting = false
  private interactionLocked = false

  /** 当前目标缩放倍率（`0.5` ~ `1`）。 */
  get scale(): number {
    return ADAPTIVE_SCALE_STEPS[this.scaleIndex] ?? 1
  }

  /** 当前分辨率缩放状态来源。 */
  get reason(): AdaptiveScaleReason {
    return this.currentReason
  }

  /** 当前是否处于动态降采样档位。 */
  get isScaledDown(): boolean {
    return this.scaleIndex < ADAPTIVE_SCALE_STEPS.length - 1
  }

  /** 当前是否处于用户交互会话中。 */
  get isInteracting(): boolean {
    return this.interacting
  }

  /** 重置到 100% 满清档位；返回缩放档位是否发生变化。 */
  reset(keepWorkEstimate = false): boolean {
    const prevIdx = this.scaleIndex
    const prevReason = this.currentReason
    this.scaleIndex = ADAPTIVE_SCALE_STEPS.length - 1
    this.currentReason = 'viewport'
    this.overBudgetStreak = 0
    this.underBudgetStreak = 0
    this.lastStepDownMs = 0
    this.lastStepUpMs = 0
    this.interactionLocked = false
    if (!keepWorkEstimate) {
      this.emaWorkMs = 0
      this.hasWorkSample = false
    }
    return prevIdx !== this.scaleIndex || prevReason !== this.currentReason
  }

  /** 进入旋转/缩放/微调交互会话：锁定中途不升档，正常流畅着色器不主动预降，避免开拖瞬间分辨率跳变。 */
  beginInteraction(): void {
    this.interacting = true
    this.interactionLocked = true
    this.underBudgetStreak = 0
  }

  /** 结束显式指针交互（随后由调用方在静置防抖结束后统一恢复满清）。 */
  endInteraction(): void {
    this.interacting = false
  }

  /** 静止防抖到期后恢复至 100% 满清分辨率并解除交互单向锁；返回缩放档位是否发生变化。 */
  settleToFull(): boolean {
    this.interacting = false
    this.interactionLocked = false
    this.overBudgetStreak = 0
    this.underBudgetStreak = 0
    if (!this.isScaledDown) return false
    this.scaleIndex = ADAPTIVE_SCALE_STEPS.length - 1
    this.currentReason = 'viewport'
    return true
  }

  /**
   * 消费一帧主预览性能遥测样本并更新动态分辨率档位；
   * 返回 `true` 表示档位或原因发生变更，调用方应同步新画布尺寸。
   */
  recordFrame(sample: AdaptiveFrameSample): boolean {
    // 切换着色器程序后的首帧伴随管线预热开销，不计入性能降级，反而重置回满清适配新图
    if (sample.programSwitched) {
      return this.reset(false)
    }

    if (sample.workMs !== null && Number.isFinite(sample.workMs) && sample.workMs >= 0) {
      this.emaWorkMs = this.hasWorkSample ? this.emaWorkMs * 0.75 + sample.workMs * 0.25 : sample.workMs
      this.hasWorkSample = true
    }

    const isInteractiveFrame = this.interacting || sample.reason === 'interactive'
    const isAnimationFrame = !isInteractiveFrame && sample.reason === 'animation' && sample.playing

    // 静态单帧（含分辨率恢复自身触发的绘制）不参与降采样判定
    if (!isInteractiveFrame && !isAnimationFrame) {
      return false
    }

    if (isInteractiveFrame) {
      this.interactionLocked = true
    }

    // 阈值显著高于 VSync 节拍（16.7 / 33.3ms）以过滤 Chromium onSubmittedWorkDone 进程回传抖动：
    // - 交互期仅看真实 CPU 耗时、rAF 排队阻塞与持续超高 GPU 耗时，彻底忽略输入事件间隔
    // - 动画期额外结合连续 30fps 帧间隔（< ~19fps）
    const cpuThreshold = isInteractiveFrame ? 22 : 24
    const rafThreshold = isInteractiveFrame ? 38 : 44
    const gpuThreshold = isInteractiveFrame ? 52 : 56
    const animIntervalThreshold = 52

    const workMs = sample.workMs
    const cpuOver = sample.cpuMs > cpuThreshold
    const rafOver = sample.rafDelayMs > rafThreshold
    const gpuOver = workMs !== null && this.emaWorkMs > gpuThreshold && workMs > gpuThreshold * 0.85
    const animIntervalOver = isAnimationFrame && sample.intervalMs !== null && sample.intervalMs > animIntervalThreshold

    const severe =
      sample.cpuMs > 55 ||
      sample.rafDelayMs > 90 ||
      (workMs !== null && workMs > 110) ||
      (isAnimationFrame && sample.intervalMs !== null && sample.intervalMs > 95)

    if (cpuOver || rafOver || gpuOver || animIntervalOver) {
      this.overBudgetStreak++
      this.underBudgetStreak = 0
      const canStepDown =
        this.scaleIndex > 0 &&
        (severe || this.overBudgetStreak >= 3) &&
        sample.now - this.lastStepDownMs >= STEP_DOWN_COOLDOWN_MS

      if (canStepDown) {
        const dropSteps = severe && this.scaleIndex >= 2 ? 2 : 1
        this.scaleIndex = Math.max(0, this.scaleIndex - dropSteps)
        this.currentReason = isInteractiveFrame ? 'interactive' : 'performance'
        this.lastStepDownMs = sample.now
        this.overBudgetStreak = 0
        this.emaWorkMs = Math.min(this.emaWorkMs * (dropSteps > 1 ? 0.65 : 0.78), gpuThreshold * 0.85)
        return true
      }
      return false
    }

    this.overBudgetStreak = 0

    // 交互期间只降不升，杜绝旋转/缩放/调参过程中的来回分辨率抖动；仅在纯动画持续富裕时平滑升档
    if (isAnimationFrame && !this.interactionLocked && this.scaleIndex < ADAPTIVE_SCALE_STEPS.length - 1) {
      const gpuUnder = workMs === null || this.emaWorkMs < 32
      const cpuUnder = sample.cpuMs < 12
      const rafUnder = sample.rafDelayMs < 24
      const intervalUnder = sample.intervalMs === null || sample.intervalMs < 38
      if (gpuUnder && cpuUnder && rafUnder && intervalUnder) {
        this.underBudgetStreak++
        if (
          this.underBudgetStreak >= 12 &&
          sample.now - this.lastStepDownMs >= STEP_UP_COOLDOWN_MS &&
          sample.now - this.lastStepUpMs >= STEP_UP_COOLDOWN_MS
        ) {
          this.scaleIndex++
          this.lastStepUpMs = sample.now
          this.underBudgetStreak = 0
          if (this.scaleIndex === ADAPTIVE_SCALE_STEPS.length - 1) {
            this.currentReason = 'viewport'
          }
          return true
        }
      } else {
        this.underBudgetStreak = 0
      }
    }

    return false
  }
}
