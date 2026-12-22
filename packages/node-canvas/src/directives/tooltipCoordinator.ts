/**
 * 全局悬停浮层（Tooltip）协同调度、四向自适应定位与统一 Vue 指令引擎。
 *
 * 职责划分：
 * - 为 `v-tip` 与 `v-port-tip` 提供互斥单例协调、预热快速切换、65ms 相邻跨缝桥接滑移与原地柔和淡出；
 * - 统一实现四向自动翻转、视口安全边距防裁切、可配置滚动容器可视裁剪检测，以及精确箭头偏移计算；
 * - 宿主可通过 `configureTooltipClipSelectors(...)` 注入业务侧滚动容器选择器，保持子包零宿主耦合。
 */

import type { ObjectDirective } from 'vue'

/** 浮层首选弹出方位（`auto` 优先在锚点上方弹出，空间不足时自动翻转至下方）。 */
export type TooltipPlacement = 'auto' | 'top' | 'bottom' | 'left' | 'right'

type ResolvedTooltipPlacement = 'top' | 'bottom' | 'left' | 'right'

interface TooltipPositionResult {
  readonly left: number
  readonly top: number
  readonly placement: ResolvedTooltipPlacement
  readonly arrowOffset: number
}

// ==================== 布局与动效时序常量 ====================
const VIEWPORT_MARGIN = 8
const ARROW_EDGE_INSET = 14
const WARM_WINDOW_MS = 280
const TAB_NAV_WINDOW_MS = 120
const LEAVE_BRIDGE_MS = 65
const EXIT_FADE_MS = 110
const GLIDE_DURATION_MS = 135
const MAX_GLIDE_DISTANCE_PX = 320

let clipContainerSelector = '.graph-surface'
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

/** 配置滚动裁剪检测容器选择器列表（宿主可在应用初始化时注入自身滚动区域）。 */
export function configureTooltipClipSelectors(selectors: readonly string[]): void {
  const cleaned = selectors.map(s => s.trim()).filter(Boolean)
  clipContainerSelector = cleaned.length > 0 ? cleaned.join(', ') : '.graph-surface'
}

// ==================== 全局输入追踪与模态弹窗悬停抑制 ====================

/** 按需挂载一次全局键盘/指针监听器，用于区分 Tab 键盘聚焦与指针移入，以及弹窗开关后的误触抑制。 */
function ensureTooltipInputTrackers(): void {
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

function isKeyboardFocusNavigation(): boolean {
  return performance.now() - lastTabKeyAt <= TAB_NAV_WINDOW_MS
}

function isPointerHoverSuppressed(event?: Event): boolean {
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

/** 在模态弹窗打开或关闭瞬间关闭现有浮层，并抑制未移动指针时由浏览器重命中合成的悬停触发。 */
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

/** 临时挂起全局悬停提示（如自定义下拉菜单展开期间），返回一次性引用计数恢复函数。 */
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

function isTooltipsSuspended(): boolean {
  return suppressDepth > 0
}

// ==================== 单例互斥调度与四向避让定位 ====================

function claimActiveTooltip(closer: () => void): void {
  if (activeCloser && activeCloser !== closer) {
    const prev = activeCloser
    activeCloser = null
    prev()
  }
  activeCloser = closer
}

function releaseActiveTooltip(closer: () => void, recordWarm = true): void {
  if (activeCloser === closer) activeCloser = null
  if (recordWarm) lastClosedAt = performance.now()
}

/** 主动关闭当前处于展示态的任意全局浮层。 */
export function dismissActiveTooltip(): void {
  if (!activeCloser) return
  const prev = activeCloser
  activeCloser = null
  prev()
}

function isTooltipWarm(): boolean {
  return activeCloser !== null || performance.now() - lastClosedAt <= WARM_WINDOW_MS
}

function resolveTooltipHost(anchor: HTMLElement): HTMLElement {
  return anchor.closest<HTMLElement>('dialog[open]') ?? document.body
}

function isAnchorClippedByScrollArea(anchor: HTMLElement, rect: DOMRect): boolean {
  if (!clipContainerSelector) return false
  const area = anchor.closest<HTMLElement>(clipContainerSelector)?.getBoundingClientRect()
  if (!area) return false
  return rect.bottom <= area.top || rect.top >= area.bottom || rect.right <= area.left || rect.left >= area.right
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

/** 根据锚点与浮层尺寸自动选择不越界的首选方位，并在边缘挤压时精确修正指示箭头偏移量。 */
function computeTooltipPlacement(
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

function applyTooltipPosition(tip: HTMLElement, pos: TooltipPositionResult): void {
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

function attachAria(anchor: HTMLElement, tipId: string): void {
  const ids = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
  if (!ids.includes(tipId)) {
    ids.push(tipId)
    anchor.setAttribute('aria-describedby', ids.join(' '))
  }
}

function detachAria(anchor: HTMLElement, tipId: string): void {
  const ids = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tipId)
  if (ids.length) anchor.setAttribute('aria-describedby', ids.join(' '))
  else anchor.removeAttribute('aria-describedby')
}

function revealInPlace(tip: HTMLElement, pos: TooltipPositionResult): void {
  tip.classList.add('is-positioning')
  tip.classList.remove('is-leaving', 'is-visible', 'is-gliding')
  applyTooltipPosition(tip, pos)
  void tip.offsetHeight
  tip.classList.remove('is-positioning')
  tip.classList.add('is-visible')
}

interface ActiveTooltip {
  anchor: HTMLElement
  tip: HTMLElement
  host: HTMLElement
  left: number
  top: number
  leaving: boolean
}

/** 统一浮层指令工厂配置（描述延迟、滚动行为、内容渲染与焦点触发策略）。 */
export interface TooltipDirectiveConfig<TRaw, TSpec extends object> {
  readonly className: string
  readonly idPrefix: string
  readonly gap: number
  readonly coldDelayMs: number
  readonly warmDelayMs: number
  readonly focusDelayMs: number
  readonly scrollBehavior: 'dismiss' | 'reposition'
  readonly dismissOnDragStart?: boolean | undefined
  readonly stripNativeTitle?: boolean | undefined
  readonly normalize: (raw: TRaw) => TSpec | null
  readonly equals: (a: TSpec | undefined, b: TSpec) => boolean
  readonly render: (tip: HTMLElement, spec: TSpec) => void
  readonly getPlacement?: ((spec: TSpec) => TooltipPlacement) | undefined
  readonly canShowOnFocus: (anchor: HTMLElement) => boolean
}

/** 构造共享全局单例协调、跨缝滑移、淡出桥接与无障碍关联的 Vue 悬浮提示指令。 */
export function createTooltipDirective<TRaw, TSpec extends object>(
  config: TooltipDirectiveConfig<TRaw, TSpec>,
): ObjectDirective<HTMLElement, TRaw> {
  const specs = new WeakMap<HTMLElement, TSpec>()
  let openState: ActiveTooltip | undefined
  let pendingAnchor: HTMLElement | undefined
  let openTimer = 0
  let leaveTimer = 0
  let removeTimer = 0
  let glideTimer = 0
  let repositionRaf = 0
  let nextTipId = 0

  function clearPendingTimer(): void {
    if (openTimer) {
      window.clearTimeout(openTimer)
      openTimer = 0
    }
    pendingAnchor = undefined
  }

  function clearExitTimers(): void {
    if (leaveTimer) {
      window.clearTimeout(leaveTimer)
      leaveTimer = 0
    }
    if (removeTimer) {
      window.clearTimeout(removeTimer)
      removeTimer = 0
    }
  }

  function clearGlideTimer(): void {
    if (glideTimer) {
      window.clearTimeout(glideTimer)
      glideTimer = 0
    }
  }

  function closeOpen(recordWarm = true): void {
    clearPendingTimer()
    clearExitTimers()
    clearGlideTimer()
    if (!openState) return
    const { anchor, tip } = openState
    openState = undefined

    detachAria(anchor, tip.id)
    tip.remove()
    if (repositionRaf) {
      cancelAnimationFrame(repositionRaf)
      repositionRaf = 0
    }
    window.removeEventListener('keydown', onWindowKeydown, true)
    window.removeEventListener('pointerdown', onWindowDismiss, true)
    if (config.scrollBehavior === 'dismiss') {
      window.removeEventListener('scroll', onWindowDismiss, true)
      window.removeEventListener('wheel', onWindowDismiss, true)
    } else {
      window.removeEventListener('scroll', schedulePlace, true)
      window.removeEventListener('wheel', schedulePlace, true)
    }
    window.removeEventListener('resize', schedulePlace)
    releaseActiveTooltip(closeFromCoordinator, recordWarm)
  }

  function startFadeOut(): void {
    leaveTimer = 0
    clearGlideTimer()
    if (!openState || openState.leaving) return
    openState.leaving = true
    detachAria(openState.anchor, openState.tip.id)
    openState.tip.classList.remove('is-visible', 'is-gliding', 'is-positioning')
    openState.tip.classList.add('is-leaving')
    removeTimer = window.setTimeout(() => {
      removeTimer = 0
      closeOpen(true)
    }, EXIT_FADE_MS)
  }

  function closeFromCoordinator(): void {
    closeOpen(false)
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') closeOpen(false)
  }

  function onWindowDismiss(): void {
    closeOpen(false)
  }

  function placementOf(spec: TSpec | undefined): TooltipPlacement {
    return spec && config.getPlacement ? config.getPlacement(spec) : 'auto'
  }

  function placeNow(): void {
    repositionRaf = 0
    if (!openState || openState.leaving) return
    const { anchor, tip } = openState
    if (!anchor.isConnected || !anchor.getClientRects().length) {
      closeOpen(false)
      return
    }
    const rect = anchor.getBoundingClientRect()
    if (isAnchorClippedByScrollArea(anchor, rect)) {
      closeOpen(false)
      return
    }
    const pos = computeTooltipPlacement(
      rect,
      tip.offsetWidth,
      tip.offsetHeight,
      placementOf(specs.get(anchor)),
      config.gap,
    )
    openState.left = pos.left
    openState.top = pos.top
    clearGlideTimer()
    tip.classList.add('is-positioning')
    tip.classList.remove('is-gliding')
    applyTooltipPosition(tip, pos)
    void tip.offsetHeight
    tip.classList.remove('is-positioning')
  }

  function schedulePlace(): void {
    if (!openState || openState.leaving) return
    if (!repositionRaf) repositionRaf = requestAnimationFrame(placeNow)
  }

  function showAnchor(anchor: HTMLElement): void {
    clearPendingTimer()
    if (isTooltipsSuspended()) return
    const spec = specs.get(anchor)
    if (!spec || !anchor.isConnected || !anchor.getClientRects().length) return

    const rect = anchor.getBoundingClientRect()
    if (isAnchorClippedByScrollArea(anchor, rect)) return

    // 1. 仍在同一锚点：若正处于桥接或淡出途中则平滑恢复可见
    if (openState && openState.anchor === anchor) {
      clearExitTimers()
      if (openState.leaving) {
        openState.leaving = false
        attachAria(anchor, openState.tip.id)
        openState.tip.classList.remove('is-leaving')
        openState.tip.classList.add('is-visible')
      }
      return
    }

    const host = resolveTooltipHost(anchor)

    // 2. 同宿主相邻控件热切换：复用浮层顺滑滑移，保持可见态零闪烁
    if (openState && openState.host === host && openState.tip.isConnected) {
      clearExitTimers()
      clearGlideTimer()
      const prevAnchor = openState.anchor
      const prevLeft = openState.left
      const prevTop = openState.top
      const wasLeaving = openState.leaving

      detachAria(prevAnchor, openState.tip.id)
      openState.anchor = anchor
      openState.leaving = false
      attachAria(anchor, openState.tip.id)
      config.render(openState.tip, spec)

      const pos = computeTooltipPlacement(
        rect,
        openState.tip.offsetWidth,
        openState.tip.offsetHeight,
        placementOf(spec),
        config.gap,
      )
      openState.left = pos.left
      openState.top = pos.top

      const dist = Math.hypot(pos.left - prevLeft, pos.top - prevTop)
      if (!wasLeaving && dist <= MAX_GLIDE_DISTANCE_PX) {
        openState.tip.classList.remove('is-leaving', 'is-positioning')
        openState.tip.classList.add('is-visible', 'is-gliding')
        applyTooltipPosition(openState.tip, pos)
        glideTimer = window.setTimeout(() => {
          glideTimer = 0
          openState?.tip.classList.remove('is-gliding')
        }, GLIDE_DURATION_MS)
      } else {
        revealInPlace(openState.tip, pos)
      }
      return
    }

    // 3. 冷启动或跨宿主挂载：先落位再原地淡入
    closeOpen(false)
    claimActiveTooltip(closeFromCoordinator)

    const tip = document.createElement('div')
    tip.className = `${config.className} is-positioning`
    tip.id = `${config.idPrefix}${++nextTipId}`
    tip.setAttribute('role', 'tooltip')
    config.render(tip, spec)

    host.append(tip)
    attachAria(anchor, tip.id)

    const pos = computeTooltipPlacement(rect, tip.offsetWidth, tip.offsetHeight, placementOf(spec), config.gap)
    revealInPlace(tip, pos)

    openState = { anchor, tip, host, left: pos.left, top: pos.top, leaving: false }

    window.addEventListener('keydown', onWindowKeydown, true)
    window.addEventListener('pointerdown', onWindowDismiss, true)
    window.addEventListener('resize', schedulePlace)
    if (config.scrollBehavior === 'dismiss') {
      window.addEventListener('scroll', onWindowDismiss, true)
      window.addEventListener('wheel', onWindowDismiss, { capture: true, passive: true })
    } else {
      window.addEventListener('scroll', schedulePlace, true)
      window.addEventListener('wheel', schedulePlace, { capture: true, passive: true })
    }
  }

  function onPointerEnter(event: Event): void {
    if (isTooltipsSuspended() || isPointerHoverSuppressed(event)) return
    if (event instanceof PointerEvent && event.buttons !== 0) return
    const anchor = event.currentTarget
    if (!(anchor instanceof HTMLElement) || !specs.has(anchor)) return

    if (openState && !openState.leaving) {
      showAnchor(anchor)
      return
    }

    clearPendingTimer()
    pendingAnchor = anchor
    const delay = openState?.leaving || isTooltipWarm() ? config.warmDelayMs : config.coldDelayMs
    openTimer = window.setTimeout(() => {
      openTimer = 0
      if (pendingAnchor === anchor) {
        pendingAnchor = undefined
        showAnchor(anchor)
      }
    }, delay)
  }

  function onPointerLeave(event: Event): void {
    const anchor = event.currentTarget
    if (!(anchor instanceof HTMLElement)) return
    if (pendingAnchor === anchor) clearPendingTimer()
    if (openState?.anchor === anchor && !openState.leaving) {
      clearExitTimers()
      leaveTimer = window.setTimeout(startFadeOut, LEAVE_BRIDGE_MS)
    }
  }

  function onFocusIn(event: Event): void {
    if (isTooltipsSuspended() || !isKeyboardFocusNavigation()) return
    const anchor = event.currentTarget
    if (!(anchor instanceof HTMLElement) || !specs.has(anchor)) return
    if (!config.canShowOnFocus(anchor)) return

    if (config.focusDelayMs <= 0) {
      showAnchor(anchor)
      return
    }

    clearPendingTimer()
    pendingAnchor = anchor
    openTimer = window.setTimeout(() => {
      openTimer = 0
      if (pendingAnchor === anchor) {
        pendingAnchor = undefined
        showAnchor(anchor)
      }
    }, config.focusDelayMs)
  }

  function onFocusOut(event: FocusEvent): void {
    const anchor = event.currentTarget
    if (!(anchor instanceof HTMLElement)) return
    const next = event.relatedTarget
    if (next instanceof Node && anchor.contains(next)) return
    if (pendingAnchor === anchor) clearPendingTimer()
    if (openState?.anchor === anchor && !openState.leaving) {
      clearExitTimers()
      startFadeOut()
    }
  }

  function onImmediateDismiss(event: Event): void {
    const anchor = event.currentTarget
    if (!(anchor instanceof HTMLElement)) return
    if (pendingAnchor === anchor) clearPendingTimer()
    if (openState?.anchor === anchor) closeOpen(false)
  }

  function syncBinding(el: HTMLElement, raw: TRaw): void {
    if (config.stripNativeTitle && el.hasAttribute('title')) {
      el.removeAttribute('title')
    }
    const prev = specs.get(el)
    const next = config.normalize(raw)
    if (!next) {
      specs.delete(el)
      if (pendingAnchor === el) clearPendingTimer()
      if (openState?.anchor === el) closeOpen(false)
      return
    }
    specs.set(el, next)
    if (openState?.anchor === el && !openState.leaving && !config.equals(prev, next)) {
      config.render(openState.tip, next)
      schedulePlace()
    }
  }

  return {
    mounted(el, binding) {
      ensureTooltipInputTrackers()
      syncBinding(el, binding.value)
      el.addEventListener('pointerenter', onPointerEnter)
      el.addEventListener('pointerleave', onPointerLeave)
      el.addEventListener('focusin', onFocusIn)
      el.addEventListener('focusout', onFocusOut)
      el.addEventListener('pointerdown', onImmediateDismiss, true)
      if (config.dismissOnDragStart) {
        el.addEventListener('dragstart', onImmediateDismiss, true)
      }
    },
    updated(el, binding) {
      syncBinding(el, binding.value)
    },
    beforeUnmount(el) {
      if (pendingAnchor === el) clearPendingTimer()
      if (openState?.anchor === el) closeOpen(false)
      specs.delete(el)
      el.removeEventListener('pointerenter', onPointerEnter)
      el.removeEventListener('pointerleave', onPointerLeave)
      el.removeEventListener('focusin', onFocusIn)
      el.removeEventListener('focusout', onFocusOut)
      el.removeEventListener('pointerdown', onImmediateDismiss, true)
      if (config.dismissOnDragStart) {
        el.removeEventListener('dragstart', onImmediateDismiss, true)
      }
    },
  }
}
