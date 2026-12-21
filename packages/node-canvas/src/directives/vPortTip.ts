/**
 * 通用画布端口与属性悬停/聚焦浮层指令（`v-port-tip`）。
 * 整个应用共用单个全局浮层 DOM，通过 `WeakMap` 关联提示内容以防卸载泄漏；
 * 内置冷启动悬停防抖、65ms 相邻跨缝桥接滑移与原地柔和淡出，杜绝鼠标扫过面板或切换相邻属性时的频闪。
 */

import type { ObjectDirective } from 'vue'
import type { PortTipContent } from '../adapter/CanvasAdapter'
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
} from './tooltipCoordinator'

const COLD_HOVER_DELAY_MS = 150
const WARM_HOVER_DELAY_MS = 35
const LEAVE_BRIDGE_MS = 65
const EXIT_FADE_MS = 110
const GLIDE_DURATION_MS = 135
const MAX_GLIDE_DISTANCE_PX = 320

interface ActivePortTip {
  anchor: HTMLElement
  tip: HTMLElement
  host: HTMLElement
  left: number
  top: number
  leaving: boolean
}

const info = new WeakMap<HTMLElement, PortTipContent>()
let open: ActivePortTip | undefined
let pendingAnchor: HTMLElement | undefined
let openTimer = 0
let leaveTimer = 0
let removeTimer = 0
let glideTimer = 0
let nextId = 0
let scheduled = 0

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

function clearPendingOpen(): void {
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

function closeImmediately(recordWarm = true): void {
  clearPendingOpen()
  clearExitTimers()
  clearGlideTimer()
  if (!open) return
  const { anchor, tip } = open
  open = undefined
  detachAria(anchor, tip.id)
  tip.remove()
  cancelAnimationFrame(scheduled)
  scheduled = 0
  window.removeEventListener('keydown', onEscape, true)
  window.removeEventListener('pointerdown', onExternalDismiss, true)
  window.removeEventListener('scroll', reposition, true)
  window.removeEventListener('resize', reposition)
  window.removeEventListener('wheel', reposition, true)
  releaseActiveTooltip(closeFromCoordinator, recordWarm)
}

function startFadeOut(): void {
  leaveTimer = 0
  clearGlideTimer()
  if (!open || open.leaving) return
  open.leaving = true
  detachAria(open.anchor, open.tip.id)
  open.tip.classList.remove('is-visible', 'is-gliding', 'is-positioning')
  open.tip.classList.add('is-leaving')
  removeTimer = window.setTimeout(() => {
    removeTimer = 0
    closeImmediately(true)
  }, EXIT_FADE_MS)
}

function closeFromCoordinator(): void {
  closeImmediately(false)
}

function onExternalDismiss(): void {
  closeImmediately(false)
}

function onEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeImmediately(false)
}

function place(): void {
  scheduled = 0
  if (!open || open.leaving) return
  const { anchor, tip } = open
  if (!anchor.isConnected || !anchor.getClientRects().length) {
    closeImmediately(false)
    return
  }
  const rect = anchor.getBoundingClientRect()
  if (isAnchorClippedByScrollArea(anchor, rect)) {
    closeImmediately(false)
    return
  }
  const pos = computeTooltipPlacement(rect, tip.offsetWidth, tip.offsetHeight, 'auto', 6)
  open.left = pos.left
  open.top = pos.top
  clearGlideTimer()
  tip.classList.add('is-positioning')
  tip.classList.remove('is-gliding')
  applyTooltipPosition(tip, pos)
  void tip.offsetHeight
  tip.classList.remove('is-positioning')
}

function reposition(): void {
  if (!open || open.leaving) return
  if (!scheduled) scheduled = requestAnimationFrame(place)
}

function renderTip(tip: HTMLElement, port: PortTipContent): void {
  const head = document.createElement('div')
  head.className = 'tip-head'
  const title = document.createElement('strong')
  title.textContent = port.label
  const dtype = document.createElement('code')
  dtype.textContent = port.codeLabel
  head.append(title, dtype)

  const bodyText = port.description?.trim() || port.typeName
  const nodes: HTMLElement[] = [head]
  if (bodyText) {
    const desc = document.createElement('p')
    desc.className = 'tip-desc'
    desc.textContent = bodyText
    nodes.push(desc)
  }
  if (port.hint) {
    const hint = document.createElement('small')
    hint.className = 'tip-hint'
    hint.textContent = port.hint
    nodes.push(hint)
  }
  tip.replaceChildren(...nodes)
  tip.dataset.type = port.typeId
  tip.style.setProperty('--type-color', port.color)
}

function hasActiveEditorFocus(anchor: HTMLElement): boolean {
  return (
    anchor.matches('input:focus, select:focus, textarea:focus') ||
    anchor.querySelector('input:focus, select:focus, textarea:focus') !== null
  )
}

function revealInPlace(tip: HTMLElement, pos: ReturnType<typeof computeTooltipPlacement>): void {
  tip.classList.add('is-positioning')
  tip.classList.remove('is-leaving', 'is-visible', 'is-gliding')
  applyTooltipPosition(tip, pos)
  void tip.offsetHeight
  tip.classList.remove('is-positioning')
  tip.classList.add('is-visible')
}

function showAnchor(anchor: HTMLElement): void {
  clearPendingOpen()
  if (isTooltipsSuspended()) return
  const port = info.get(anchor)
  if (!port || !anchor.isConnected || !anchor.getClientRects().length) return

  const rect = anchor.getBoundingClientRect()
  if (isAnchorClippedByScrollArea(anchor, rect)) return

  // 1. 仍在同一锚点（含刚进入桥接期或淡出途中重新移回）：直接恢复可见，零重建零闪烁
  if (open && open.anchor === anchor) {
    clearExitTimers()
    if (open.leaving) {
      open.leaving = false
      attachAria(anchor, open.tip.id)
      open.tip.classList.remove('is-leaving')
      open.tip.classList.add('is-visible')
    }
    return
  }

  const host = resolveTooltipHost(anchor)

  // 2. 同宿主内的相邻锚点热切换：复用现存浮层直接滑移到位，保持 opacity: 1 零闪灭
  if (open && open.host === host && open.tip.isConnected) {
    clearExitTimers()
    clearGlideTimer()
    const prevAnchor = open.anchor
    const prevLeft = open.left
    const prevTop = open.top
    const wasLeaving = open.leaving

    detachAria(prevAnchor, open.tip.id)
    open.anchor = anchor
    open.leaving = false
    attachAria(anchor, open.tip.id)
    renderTip(open.tip, port)

    const pos = computeTooltipPlacement(rect, open.tip.offsetWidth, open.tip.offsetHeight, 'auto', 6)
    open.left = pos.left
    open.top = pos.top

    const dist = Math.hypot(pos.left - prevLeft, pos.top - prevTop)
    if (!wasLeaving && dist <= MAX_GLIDE_DISTANCE_PX) {
      open.tip.classList.remove('is-leaving', 'is-positioning')
      open.tip.classList.add('is-visible', 'is-gliding')
      applyTooltipPosition(open.tip, pos)
      glideTimer = window.setTimeout(() => {
        glideTimer = 0
        open?.tip.classList.remove('is-gliding')
      }, GLIDE_DURATION_MS)
    } else {
      revealInPlace(open.tip, pos)
    }
    return
  }

  // 3. 冷启动或跨宿主（如进入原生 <dialog> Top Layer）：先定位后原地柔和淡入
  closeImmediately(false)
  claimActiveTooltip(closeFromCoordinator)
  const tip = document.createElement('div')
  tip.className = 'graph-port-tip is-positioning'
  tip.id = 'starry-port-type-' + ++nextId
  tip.setAttribute('role', 'tooltip')
  renderTip(tip, port)
  host.append(tip)
  attachAria(anchor, tip.id)

  const pos = computeTooltipPlacement(rect, tip.offsetWidth, tip.offsetHeight, 'auto', 6)
  revealInPlace(tip, pos)

  open = { anchor, tip, host, left: pos.left, top: pos.top, leaving: false }
  window.addEventListener('keydown', onEscape, true)
  window.addEventListener('pointerdown', onExternalDismiss, true)
  window.addEventListener('resize', reposition)
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('wheel', reposition, { capture: true, passive: true })
}

function onPointerEnter(event: Event): void {
  if (isTooltipsSuspended() || isPointerHoverSuppressed(event)) return
  if (event instanceof PointerEvent && event.buttons !== 0) return
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (!info.has(anchor)) return

  // 若已有可见浮层（含 65ms 跨缝桥接期内），立即无闪烁滑移切换
  if (open && !open.leaving) {
    showAnchor(anchor)
    return
  }

  clearPendingOpen()
  pendingAnchor = anchor
  const delay = open?.leaving || isTooltipWarm() ? WARM_HOVER_DELAY_MS : COLD_HOVER_DELAY_MS
  openTimer = window.setTimeout(() => {
    openTimer = 0
    if (pendingAnchor === anchor) {
      pendingAnchor = undefined
      showAnchor(anchor)
    }
  }, delay)
}

function onFocusIn(event: Event): void {
  if (isTooltipsSuspended()) return
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  // 仅响应真实键盘 Tab 聚焦导航，屏蔽弹窗自动聚焦、关闭后焦点还原及鼠标点击引起的异常展开
  if (!isKeyboardFocusNavigation()) return
  if (hasActiveEditorFocus(anchor)) return
  if (!anchor.matches(':focus-visible') && !anchor.querySelector(':focus-visible')) return
  showAnchor(anchor)
}

function leave(event: Event): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (pendingAnchor === anchor) clearPendingOpen()
  // 指针移出锚点范围后启动 65ms 跨缝桥接期，若未移入下一属性则平滑淡出收起（不受内部焦点阻拦）
  if (open?.anchor === anchor && !open.leaving) {
    clearExitTimers()
    leaveTimer = window.setTimeout(startFadeOut, LEAVE_BRIDGE_MS)
  }
}

function onFocusOut(event: FocusEvent): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  const next = event.relatedTarget
  if (next instanceof Node && anchor.contains(next)) return
  if (pendingAnchor === anchor) clearPendingOpen()
  if (open?.anchor === anchor && !open.leaving) {
    clearExitTimers()
    startFadeOut()
  }
}

function dismiss(event: Event): void {
  const anchor = event.currentTarget
  if (pendingAnchor === anchor) clearPendingOpen()
  if (open?.anchor === anchor) closeImmediately(false)
}

/** 绑定到画布端口按钮或任意属性控件行的 Vue 自定义指令。 */
export const vPortTip: ObjectDirective<HTMLElement, PortTipContent | undefined> = {
  mounted(el, binding) {
    ensureTooltipInputTrackers()
    if (binding.value) info.set(el, binding.value)
    el.addEventListener('pointerenter', onPointerEnter)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('focusin', onFocusIn)
    el.addEventListener('focusout', onFocusOut)
    el.addEventListener('pointerdown', dismiss, true)
  },
  updated(el, binding) {
    const previous = info.get(el)
    const port = binding.value
    if (!port) {
      info.delete(el)
      if (pendingAnchor === el) clearPendingOpen()
      if (open?.anchor === el) closeImmediately(false)
      return
    }
    info.set(el, port)
    if (
      open?.anchor === el &&
      !open.leaving &&
      (previous?.typeId !== port.typeId ||
        previous.codeLabel !== port.codeLabel ||
        previous.label !== port.label ||
        previous.direction !== port.direction ||
        previous.description !== port.description ||
        previous.hint !== port.hint)
    ) {
      renderTip(open.tip, port)
      reposition()
    }
  },
  beforeUnmount(el) {
    if (pendingAnchor === el) clearPendingOpen()
    if (open?.anchor === el) closeImmediately(false)
    info.delete(el)
    el.removeEventListener('pointerenter', onPointerEnter)
    el.removeEventListener('pointerleave', leave)
    el.removeEventListener('focusin', onFocusIn)
    el.removeEventListener('focusout', onFocusOut)
    el.removeEventListener('pointerdown', dismiss, true)
  },
}
