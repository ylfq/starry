/**
 * 通用画布端口与属性悬停/聚焦浮层指令（`v-port-tip`）。
 * 整个应用共用单个全局浮层 DOM，通过 `WeakMap` 关联提示内容以防卸载泄漏，
 * 顶部同行展示「标题 + 类型标签」，下方展示该端口/属性的说明信息与可选泛型约束 `hint`。
 */

import type { ObjectDirective } from 'vue'
import type { PortTipContent } from '../adapter/CanvasAdapter'
import {
  applyTooltipPosition,
  claimActiveTooltip,
  computeTooltipPlacement,
  isAnchorClippedByScrollArea,
  releaseActiveTooltip,
  resolveTooltipHost,
} from './tooltipCoordinator'

const info = new WeakMap<HTMLElement, PortTipContent>()
let open: { anchor: HTMLElement; tip: HTMLElement } | undefined
let nextId = 0
let scheduled = 0

function close(recordWarm = true): void {
  if (!open) return
  const { anchor, tip } = open
  open = undefined
  const ids = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id)
  if (ids.length) anchor.setAttribute('aria-describedby', ids.join(' '))
  else anchor.removeAttribute('aria-describedby')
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

function closeFromCoordinator(): void {
  close(false)
}

function onExternalDismiss(): void {
  close(false)
}

function onEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape') close(false)
}

function place(): void {
  scheduled = 0
  if (!open) return
  const { anchor, tip } = open
  if (!anchor.isConnected || !anchor.getClientRects().length) {
    close(false)
    return
  }
  const rect = anchor.getBoundingClientRect()
  if (isAnchorClippedByScrollArea(anchor, rect)) {
    close(false)
    return
  }
  const box = tip.getBoundingClientRect()
  const pos = computeTooltipPlacement(rect, box.width, box.height, 'auto', 8)
  applyTooltipPosition(tip, pos)
}

function reposition(): void {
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

function show(event: Event): void {
  if (event instanceof PointerEvent && event.buttons !== 0) return
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (event.type === 'focusin' && hasActiveEditorFocus(anchor)) return
  const port = info.get(anchor)
  if (!port || open?.anchor === anchor) return
  close(false)
  claimActiveTooltip(closeFromCoordinator)
  const tip = document.createElement('div')
  tip.className = 'graph-port-tip'
  tip.id = 'starry-port-type-' + ++nextId
  tip.setAttribute('role', 'tooltip')
  renderTip(tip, port)
  const host = resolveTooltipHost(anchor)
  host.append(tip)
  anchor.setAttribute('aria-describedby', [anchor.getAttribute('aria-describedby'), tip.id].filter(Boolean).join(' '))
  open = { anchor, tip }
  place()
  window.addEventListener('keydown', onEscape, true)
  window.addEventListener('pointerdown', onExternalDismiss, true)
  window.addEventListener('resize', reposition)
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('wheel', reposition, { capture: true, passive: true })
}

function leave(event: Event): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (open?.anchor === anchor && !anchor.contains(document.activeElement)) close()
}

function onFocusOut(event: FocusEvent): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  const next = event.relatedTarget
  if (next instanceof Node && anchor.contains(next)) return
  if (open?.anchor === anchor) close()
}

function dismiss(event: Event): void {
  if (open?.anchor === event.currentTarget) close()
}

/** 绑定到画布端口按钮或任意属性控件行的 Vue 自定义指令。 */
export const vPortTip: ObjectDirective<HTMLElement, PortTipContent | undefined> = {
  mounted(el, binding) {
    if (binding.value) info.set(el, binding.value)
    el.addEventListener('pointerenter', show)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('focusin', show)
    el.addEventListener('focusout', onFocusOut)
    el.addEventListener('pointerdown', dismiss, true)
  },
  updated(el, binding) {
    const previous = info.get(el)
    const port = binding.value
    if (!port) {
      info.delete(el)
      if (open?.anchor === el) close()
      return
    }
    info.set(el, port)
    if (
      open?.anchor === el &&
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
    if (open?.anchor === el) close()
    info.delete(el)
    el.removeEventListener('pointerenter', show)
    el.removeEventListener('pointerleave', leave)
    el.removeEventListener('focusin', show)
    el.removeEventListener('focusout', onFocusOut)
    el.removeEventListener('pointerdown', dismiss, true)
  },
}
