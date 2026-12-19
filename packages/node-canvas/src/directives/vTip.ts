/**
 * 通用 UI 悬停与聚焦浮层指令（`v-tip`），用于全面替代浏览器原生 `title` 提示。
 *
 * 特性与交互设计：
 * - 支持极简纯字符串（自动识别末尾键盘快捷键括号并渲染为等宽 `<kbd>` 键帽）与结构化 `UiTipSpec` 富内容；
 * - 内置冷启动防抖（`240ms`）、65ms 相邻按钮跨缝桥接滑移与原地柔和淡出，杜绝鼠标扫过工具栏/节点库时闪烁干扰；
 * - 与 `v-port-tip` 共享全局单例协调器，确保任意时刻仅呈现一枚浮层；四向自动避障并带精准指向锚点的装饰箭头；
 * - 自动适配原生 `<dialog open>` 顶层挂载与无障碍 `role="tooltip"` / `aria-describedby` 关联，零 `backdrop-filter` 开销。
 */

import type { ObjectDirective } from 'vue'
import {
  applyTooltipPosition,
  claimActiveTooltip,
  computeTooltipPlacement,
  ensureTooltipInputTrackers,
  isAnchorClippedByScrollArea,
  isKeyboardFocusNavigation,
  isPointerHoverSuppressed,
  isTooltipsSuspended,
  isTooltipWarm,
  releaseActiveTooltip,
  resolveTooltipHost,
  type TooltipPlacement,
} from './tooltipCoordinator'

/** 浮层首选弹出方位类型导出别名。 */
export type UiTipPlacement = TooltipPlacement

/** 结构化自定义悬停提示规格。 */
export interface UiTipSpec {
  /** 主标题或简短提示文案。 */
  readonly text: string
  /** 可选次级标识徽章（如英文名、类型名或节点 ID）。 */
  readonly badge?: string | undefined
  /** 可选键盘快捷键徽章（渲染为独立 `<kbd>` 键帽）。 */
  readonly shortcut?: string | undefined
  /** 可选等宽代码块（如 WGSL 函数签名、表达式）。 */
  readonly code?: string | undefined
  /** 可选补充说明正文。 */
  readonly description?: string | undefined
  /** 可选底部轻量操作指引（如「点击添加或拖入画布」）。 */
  readonly hint?: string | undefined
  /** 可选主题强调色（默认主题青色 `#38e8ff`）。 */
  readonly accent?: string | undefined
  /** 首选弹出方向（默认 `'auto'`）。 */
  readonly placement?: UiTipPlacement | undefined
}

/** `v-tip` 指令接受的绑定值类型。 */
export type UiTipValue = string | UiTipSpec | null | undefined

const COLD_HOVER_DELAY_MS = 240
const WARM_HOVER_DELAY_MS = 45
const FOCUS_DELAY_MS = 90
const LEAVE_BRIDGE_MS = 65
const EXIT_FADE_MS = 110
const GLIDE_DURATION_MS = 135
const MAX_GLIDE_DISTANCE_PX = 320

/** 识别纯文本末尾标准键盘快捷键标记，如 `(Ctrl+Z)`、`([)`、`(G)`、`(?)`、`(Space)`。 */
const TRAILING_SHORTCUT_RE =
  /^(.*?)\s*\(((?:(?:Ctrl|Shift|Alt|Cmd|Meta)\+)*(?:[A-Z]|Space|Esc|Enter|Tab|Del|Backspace|\[|\]|\/|\?|\+|-))\)$/

interface ActiveUiTip {
  anchor: HTMLElement
  tip: HTMLElement
  host: HTMLElement
  left: number
  top: number
  leaving: boolean
}

const specs = new WeakMap<HTMLElement, UiTipSpec>()

let openState: ActiveUiTip | undefined
let pendingAnchor: HTMLElement | undefined
let openTimer = 0
let leaveTimer = 0
let removeTimer = 0
let glideTimer = 0
let repositionRaf = 0
let nextTipId = 0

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

function normalizeTipValue(raw: UiTipValue): UiTipSpec | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const match = TRAILING_SHORTCUT_RE.exec(trimmed)
    if (match && match[1] && match[2]) {
      return { text: match[1].trim(), shortcut: match[2] }
    }
    return { text: trimmed }
  }
  const text = raw.text?.trim() ?? ''
  if (!text && !raw.description && !raw.code) return null
  return { ...raw, text }
}

function sameTipSpec(a: UiTipSpec | undefined, b: UiTipSpec | null): boolean {
  if (!a || !b) return false
  return (
    a.text === b.text &&
    a.badge === b.badge &&
    a.shortcut === b.shortcut &&
    a.code === b.code &&
    a.description === b.description &&
    a.hint === b.hint &&
    a.accent === b.accent &&
    a.placement === b.placement
  )
}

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
  window.removeEventListener('scroll', onWindowDismiss, true)
  window.removeEventListener('wheel', onWindowDismiss, true)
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
  const spec = specs.get(anchor)
  const pos = computeTooltipPlacement(rect, tip.offsetWidth, tip.offsetHeight, spec?.placement ?? 'auto', 8)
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

function renderTipContent(tip: HTMLElement, spec: UiTipSpec): void {
  const isRich = Boolean(spec.description || spec.code || spec.hint || spec.badge)
  tip.classList.toggle('is-rich', isRich)

  if (spec.accent) tip.style.setProperty('--tip-accent', spec.accent)
  else tip.style.removeProperty('--tip-accent')

  const nodes: HTMLElement[] = []

  if (spec.text || spec.badge || spec.shortcut) {
    const head = document.createElement('div')
    head.className = 'ui-tip-head'

    if (spec.text) {
      const title = document.createElement('span')
      title.className = 'ui-tip-title'
      title.textContent = spec.text
      head.append(title)
    }

    if (spec.badge) {
      const badge = document.createElement('span')
      badge.className = 'ui-tip-badge'
      badge.textContent = spec.badge
      head.append(badge)
    }

    if (spec.shortcut) {
      const kbd = document.createElement('kbd')
      kbd.className = 'ui-tip-kbd'
      kbd.textContent = spec.shortcut
      head.append(kbd)
    }

    nodes.push(head)
  }

  if (spec.code) {
    const code = document.createElement('code')
    code.className = 'ui-tip-code'
    code.textContent = spec.code
    nodes.push(code)
  }

  if (spec.description) {
    const desc = document.createElement('p')
    desc.className = 'ui-tip-desc'
    desc.textContent = spec.description
    nodes.push(desc)
  }

  if (spec.hint) {
    const hint = document.createElement('small')
    hint.className = 'ui-tip-hint'
    hint.textContent = spec.hint
    nodes.push(hint)
  }

  tip.replaceChildren(...nodes)
}

function revealInPlace(tip: HTMLElement, pos: ReturnType<typeof computeTooltipPlacement>): void {
  tip.classList.add('is-positioning')
  tip.classList.remove('is-leaving', 'is-visible', 'is-gliding')
  applyTooltipPosition(tip, pos)
  void tip.offsetHeight
  tip.classList.remove('is-positioning')
  tip.classList.add('is-visible')
}

function showNow(anchor: HTMLElement): void {
  clearPendingTimer()
  if (isTooltipsSuspended()) return
  const spec = specs.get(anchor)
  if (!spec || !anchor.isConnected || !anchor.getClientRects().length) return

  const rect = anchor.getBoundingClientRect()
  if (isAnchorClippedByScrollArea(anchor, rect)) return

  // 1. 同一锚点：若正处于桥接或淡出途中则平滑恢复可见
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
    renderTipContent(openState.tip, spec)

    const pos = computeTooltipPlacement(
      rect,
      openState.tip.offsetWidth,
      openState.tip.offsetHeight,
      spec.placement ?? 'auto',
      8,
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
  tip.className = 'starry-tip is-positioning'
  tip.id = 'starry-ui-tip-' + ++nextTipId
  tip.setAttribute('role', 'tooltip')
  renderTipContent(tip, spec)

  host.append(tip)
  attachAria(anchor, tip.id)

  const pos = computeTooltipPlacement(rect, tip.offsetWidth, tip.offsetHeight, spec.placement ?? 'auto', 8)
  revealInPlace(tip, pos)

  openState = { anchor, tip, host, left: pos.left, top: pos.top, leaving: false }

  window.addEventListener('keydown', onWindowKeydown, true)
  window.addEventListener('pointerdown', onWindowDismiss, true)
  window.addEventListener('scroll', onWindowDismiss, true)
  window.addEventListener('wheel', onWindowDismiss, { capture: true, passive: true })
  window.addEventListener('resize', schedulePlace)
}

function isTextEditable(el: HTMLElement): boolean {
  return (
    el.matches('input, textarea, select') &&
    !el.matches('input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"]')
  )
}

function onPointerEnter(event: Event): void {
  if (isTooltipsSuspended() || isPointerHoverSuppressed(event)) return
  if (event instanceof PointerEvent && event.buttons !== 0) return
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (!specs.has(anchor)) return

  // 若已有可见浮层（含 65ms 跨缝桥接期内），立即无闪烁滑移切换
  if (openState && !openState.leaving) {
    showNow(anchor)
    return
  }

  clearPendingTimer()
  pendingAnchor = anchor
  const delay = openState?.leaving || isTooltipWarm() ? WARM_HOVER_DELAY_MS : COLD_HOVER_DELAY_MS
  openTimer = window.setTimeout(() => {
    openTimer = 0
    if (pendingAnchor === anchor) {
      pendingAnchor = undefined
      showNow(anchor)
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
  if (!(anchor instanceof HTMLElement)) return
  if (!specs.has(anchor)) return
  // 文本框获取输入焦点时避免浮层遮挡键入内容（仅悬停或键盘导航聚焦非输入控件时展示）
  if (isTextEditable(anchor)) return
  if (!anchor.matches(':focus-visible')) return

  clearPendingTimer()
  pendingAnchor = anchor
  openTimer = window.setTimeout(() => {
    openTimer = 0
    if (pendingAnchor === anchor) {
      pendingAnchor = undefined
      showNow(anchor)
    }
  }, FOCUS_DELAY_MS)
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

function syncBinding(el: HTMLElement, raw: UiTipValue): void {
  // 兜底清除可能残留的原生 title 属性，杜绝浏览器弹出默认黄色/白色提示框
  if (el.hasAttribute('title')) {
    el.removeAttribute('title')
  }
  const prev = specs.get(el)
  const next = normalizeTipValue(raw)
  if (!next) {
    specs.delete(el)
    if (pendingAnchor === el) clearPendingTimer()
    if (openState?.anchor === el) closeOpen(false)
    return
  }
  specs.set(el, next)
  if (openState?.anchor === el && !openState.leaving && !sameTipSpec(prev, next)) {
    renderTipContent(openState.tip, next)
    schedulePlace()
  }
}

/** 绑定到任意按钮、徽章、控件或列表项的自定义 UI 悬停提示指令。 */
export const vTip: ObjectDirective<HTMLElement, UiTipValue> = {
  mounted(el, binding) {
    ensureTooltipInputTrackers()
    syncBinding(el, binding.value)
    el.addEventListener('pointerenter', onPointerEnter)
    el.addEventListener('pointerleave', onPointerLeave)
    el.addEventListener('focusin', onFocusIn)
    el.addEventListener('focusout', onFocusOut)
    el.addEventListener('pointerdown', onImmediateDismiss, true)
    el.addEventListener('dragstart', onImmediateDismiss, true)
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
    el.removeEventListener('dragstart', onImmediateDismiss, true)
  },
}
