/**
 * 全局悬停浮层（Tooltip）协同调度与四向自适应定位引擎。
 *
 * 职责划分：
 * - 为 `v-tip`（通用界面控件悬停提示）与 `v-port-tip`（端口/属性类型浮层）提供互斥单例协调，确保全应用任意时刻至多展示一枚悬停提示；
 * - 记录最近一次浮层关闭时间以支持连续滑过相邻按钮时的「预热快速切换」体验；
 * - 统一实现四向自动翻转、视口安全边距防裁切、滚动容器可视裁剪检测，以及指向锚点中心的精确箭头偏移计算。
 */

/** 浮层首选弹出方位（`auto` 优先在锚点上方弹出，空间不足时自动翻转至下方）。 */
export type TooltipPlacement = 'auto' | 'top' | 'bottom' | 'left' | 'right'

/** 经过视口空间检测后的最终落位方向。 */
export type ResolvedTooltipPlacement = 'top' | 'bottom' | 'left' | 'right'

/** 四向定位与指示箭头偏移计算结果。 */
export interface TooltipPositionResult {
  readonly left: number
  readonly top: number
  readonly placement: ResolvedTooltipPlacement
  /** 指示箭头相对浮层左上角的局部像素偏移（水平方向或垂直方向，视 `placement` 而定）。 */
  readonly arrowOffset: number
}

const VIEWPORT_MARGIN = 8
const ARROW_EDGE_INSET = 14
const WARM_WINDOW_MS = 280
const TAB_NAV_WINDOW_MS = 120
const CLIP_CONTAINER_SELECTOR = '.graph-surface, .properties, .node-list, .showcase-page'

let activeCloser: (() => void) | null = null
let lastClosedAt = 0
let suppressDepth = 0
let inputTrackersInstalled = false
let lastTabKeyAt = 0
let hasPointerPos = false
let lastPointerX = 0
let lastPointerY = 0
let pointerHoverSuppressed = false
let hasSuppressOrigin = false
let suppressOriginX = 0
let suppressOriginY = 0

/** 注册一次性的全局键盘导航与指针位移跟踪，避免弹窗/点击焦点回流误触悬停提示。 */
export function ensureTooltipInputTrackers(): void {
  if (inputTrackersInstalled || typeof window === 'undefined') return
  inputTrackersInstalled = true

  window.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Tab') {
        lastTabKeyAt = performance.now()
        pointerHoverSuppressed = false
        hasSuppressOrigin = false
      } else if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        lastTabKeyAt = 0
      }
    },
    true,
  )

  window.addEventListener(
    'pointerdown',
    event => {
      lastTabKeyAt = 0
      hasPointerPos = true
      lastPointerX = event.clientX
      lastPointerY = event.clientY
    },
    { capture: true, passive: true },
  )

  window.addEventListener(
    'pointermove',
    event => {
      const x = event.clientX
      const y = event.clientY
      hasPointerPos = true
      lastPointerX = x
      lastPointerY = y
      if (!pointerHoverSuppressed) return
      if (!hasSuppressOrigin) {
        hasSuppressOrigin = true
        suppressOriginX = x
        suppressOriginY = y
        return
      }
      if (Math.hypot(x - suppressOriginX, y - suppressOriginY) >= 2) {
        pointerHoverSuppressed = false
        hasSuppressOrigin = false
      }
    },
    { capture: true, passive: true },
  )
}

/** 当前焦点变化是否由真实的键盘 Tab 导航触发（排除点击、弹窗自动聚焦与关闭后焦点还原）。 */
export function isKeyboardFocusNavigation(): boolean {
  return performance.now() - lastTabKeyAt <= TAB_NAV_WINDOW_MS
}

/**
 * 当前是否处于弹窗切换后的合成 pointerenter 抑制期（直到用户真实移动指针）。
 * 若事件自带坐标已相对抑制原点位移 >= 2px，立即解除抑制，避免快速单步移入时因 pointerenter 先于 pointermove 而漏触发。
 */
export function isPointerHoverSuppressed(event?: Event): boolean {
  if (!pointerHoverSuppressed) return false
  if (event instanceof PointerEvent) {
    const x = event.clientX
    const y = event.clientY
    hasPointerPos = true
    lastPointerX = x
    lastPointerY = y
    if (hasSuppressOrigin && Math.hypot(x - suppressOriginX, y - suppressOriginY) >= 2) {
      pointerHoverSuppressed = false
      hasSuppressOrigin = false
      return false
    }
  }
  return true
}

/**
 * 在模态弹窗打开或关闭瞬间关闭现有浮层，并抑制未移动指针时由浏览器重命中合成的悬停触发。
 */
export function suppressHoverUntilMove(): void {
  ensureTooltipInputTrackers()
  dismissActiveTooltip()
  lastTabKeyAt = 0
  pointerHoverSuppressed = true
  if (hasPointerPos) {
    hasSuppressOrigin = true
    suppressOriginX = lastPointerX
    suppressOriginY = lastPointerY
  } else {
    hasSuppressOrigin = false
  }
}

/**
 * 临时挂起全局悬停提示（如自定义下拉菜单展开期间），并立即关闭当前活动提示。
 * 返回一次性恢复函数，采用引用计数以安全兼容嵌套或并发切换场景。
 */
export function suspendTooltips(): () => void {
  suppressDepth += 1
  dismissActiveTooltip()
  let released = false
  return () => {
    if (released) return
    released = true
    suppressDepth = Math.max(0, suppressDepth - 1)
  }
}

/** 查询当前是否处于全局悬停提示挂起态（例如下拉菜单展开中）。 */
export function isTooltipsSuspended(): boolean {
  return suppressDepth > 0
}

/**
 * 激活一枚新的全局浮层前，先互斥关闭已存在的任意其他浮层（跨 `v-tip` 与 `v-port-tip`）。
 */
export function claimActiveTooltip(closer: () => void): void {
  if (activeCloser && activeCloser !== closer) {
    const prev = activeCloser
    activeCloser = null
    prev()
  }
  activeCloser = closer
}

/** 释放当前已关闭浮层的全局占用登记，并刷新预热时间戳。 */
export function releaseActiveTooltip(closer: () => void, recordWarm = true): void {
  if (activeCloser === closer) {
    activeCloser = null
  }
  if (recordWarm) {
    lastClosedAt = performance.now()
  }
}

/** 主动关闭当前处于展示态的任意全局浮层。 */
export function dismissActiveTooltip(): void {
  if (!activeCloser) return
  const prev = activeCloser
  activeCloser = null
  prev()
}

/** 查询当前是否已有处于展示态或退场桥接期的全局浮层。 */
export function isAnyTooltipActive(): boolean {
  return activeCloser !== null
}

/** 判断当前是否处于连续浏览浮层的预热窗口内（用于缩短相邻按钮切换延迟）。 */
export function isTooltipWarm(): boolean {
  return activeCloser !== null || performance.now() - lastClosedAt <= WARM_WINDOW_MS
}

/** 解析浮层挂载宿主：处于原生 `<dialog open>` 顶层时挂入该对话框内部，避免被浏览器的 Top Layer 遮挡。 */
export function resolveTooltipHost(anchor: HTMLElement): HTMLElement {
  return anchor.closest<HTMLElement>('dialog[open]') ?? document.body
}

/** 检测锚点元素是否已完全滚动出所属可滚容器的可视边界。 */
export function isAnchorClippedByScrollArea(anchor: HTMLElement, rect: DOMRect): boolean {
  const area = anchor.closest<HTMLElement>(CLIP_CONTAINER_SELECTOR)?.getBoundingClientRect()
  if (!area) return false
  return rect.bottom <= area.top || rect.top >= area.bottom || rect.right <= area.left || rect.left >= area.right
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

/**
 * 计算浮层在视口中的安全坐标、自动翻转后的最终方位与精准指向锚点中心的箭头偏移量。
 */
export function computeTooltipPlacement(
  anchorRect: DOMRect,
  tipWidth: number,
  tipHeight: number,
  preferred: TooltipPlacement = 'auto',
  gap = 8,
): TooltipPositionResult {
  const vw = window.innerWidth
  const vh = window.innerHeight

  const spaceTop = anchorRect.top - VIEWPORT_MARGIN
  const spaceBottom = vh - anchorRect.bottom - VIEWPORT_MARGIN
  const spaceLeft = anchorRect.left - VIEWPORT_MARGIN
  const spaceRight = vw - anchorRect.right - VIEWPORT_MARGIN

  let placement: ResolvedTooltipPlacement
  if (preferred === 'bottom') {
    placement = spaceBottom >= tipHeight + gap || spaceBottom >= spaceTop ? 'bottom' : 'top'
  } else if (preferred === 'right') {
    if (spaceRight >= tipWidth + gap) placement = 'right'
    else if (spaceLeft >= tipWidth + gap) placement = 'left'
    else placement = spaceTop >= tipHeight + gap ? 'top' : 'bottom'
  } else if (preferred === 'left') {
    if (spaceLeft >= tipWidth + gap) placement = 'left'
    else if (spaceRight >= tipWidth + gap) placement = 'right'
    else placement = spaceTop >= tipHeight + gap ? 'top' : 'bottom'
  } else {
    // `'auto'` 与 `'top'` 默认优先置顶，顶部空间不足且下方更充裕时自动下翻
    placement = spaceTop >= tipHeight + gap || spaceTop >= spaceBottom ? 'top' : 'bottom'
  }

  let left = 0
  let top = 0
  let arrowOffset = 0

  if (placement === 'top' || placement === 'bottom') {
    const anchorCenterX = anchorRect.left + anchorRect.width * 0.5
    left = clamp(anchorCenterX - tipWidth * 0.5, VIEWPORT_MARGIN, vw - tipWidth - VIEWPORT_MARGIN)
    top =
      placement === 'top'
        ? clamp(anchorRect.top - tipHeight - gap, VIEWPORT_MARGIN, vh - tipHeight - VIEWPORT_MARGIN)
        : clamp(anchorRect.bottom + gap, VIEWPORT_MARGIN, vh - tipHeight - VIEWPORT_MARGIN)
    arrowOffset = clamp(anchorCenterX - left, ARROW_EDGE_INSET, Math.max(ARROW_EDGE_INSET, tipWidth - ARROW_EDGE_INSET))
  } else {
    const anchorCenterY = anchorRect.top + anchorRect.height * 0.5
    left =
      placement === 'right'
        ? clamp(anchorRect.right + gap, VIEWPORT_MARGIN, vw - tipWidth - VIEWPORT_MARGIN)
        : clamp(anchorRect.left - tipWidth - gap, VIEWPORT_MARGIN, vw - tipWidth - VIEWPORT_MARGIN)
    top = clamp(anchorCenterY - tipHeight * 0.5, VIEWPORT_MARGIN, vh - tipHeight - VIEWPORT_MARGIN)
    arrowOffset = clamp(anchorCenterY - top, ARROW_EDGE_INSET, Math.max(ARROW_EDGE_INSET, tipHeight - ARROW_EDGE_INSET))
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
    arrowOffset: Math.round(arrowOffset),
  }
}

/** 将定位结果写入浮层 DOM 的 GPU 合成变量与方位属性，驱动无闪烁定位与方向指示箭头对齐。 */
export function applyTooltipPosition(tip: HTMLElement, pos: TooltipPositionResult): void {
  tip.dataset.placement = pos.placement
  tip.style.setProperty('--tip-x', `${pos.left}px`)
  tip.style.setProperty('--tip-y', `${pos.top}px`)
  if (pos.placement === 'top' || pos.placement === 'bottom') {
    tip.style.setProperty('--tip-arrow-x', `${pos.arrowOffset}px`)
    tip.style.removeProperty('--tip-arrow-y')
  } else {
    tip.style.setProperty('--tip-arrow-y', `${pos.arrowOffset}px`)
    tip.style.removeProperty('--tip-arrow-x')
  }
}
