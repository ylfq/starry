/**
 * 通用画布端口悬停/聚焦浮层指令（`v-port-tip`）。
 * 整个画布共用单个全局浮层 DOM，通过 `WeakMap` 关联端口提示内容以防卸载泄漏，
 * 完全领域无关，支持可选附加约束说明 `hint`。
 */

import type { ObjectDirective } from 'vue'
import type { PortTipContent } from '../adapter/CanvasAdapter'

const info = new WeakMap<HTMLElement, PortTipContent>()
let open: { anchor: HTMLElement; tip: HTMLElement } | undefined
let nextId = 0
let scheduled = 0

function close(): void {
  if (!open) return
  const { anchor, tip } = open
  const ids = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id)
  if (ids.length) anchor.setAttribute('aria-describedby', ids.join(' '))
  else anchor.removeAttribute('aria-describedby')
  tip.remove()
  open = undefined
  cancelAnimationFrame(scheduled)
  scheduled = 0
  window.removeEventListener('keydown', onEscape, true)
  window.removeEventListener('pointerdown', close, true)
  window.removeEventListener('scroll', reposition, true)
  window.removeEventListener('resize', reposition)
  window.removeEventListener('wheel', reposition, true)
}

function onEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape') close()
}

function place(): void {
  scheduled = 0
  if (!open) return
  const { anchor, tip } = open
  if (!anchor.isConnected || !anchor.getClientRects().length) {
    close()
    return
  }
  const rect = anchor.getBoundingClientRect()
  const area = anchor.closest('.graph-surface')?.getBoundingClientRect()
  if (
    area &&
    (rect.bottom <= area.top || rect.top >= area.bottom || rect.right <= area.left || rect.left >= area.right)
  ) {
    close()
    return
  }
  const box = tip.getBoundingClientRect()
  const x = Math.max(6, Math.min(window.innerWidth - box.width - 6, rect.left + (rect.width - box.width) / 2))
  const y =
    rect.top >= box.height + 12
      ? rect.top - box.height - 6
      : Math.min(window.innerHeight - box.height - 6, rect.bottom + 6)
  tip.style.left = x + 'px'
  tip.style.top = y + 'px'
}

function reposition(): void {
  if (!scheduled) scheduled = requestAnimationFrame(place)
}

function renderTip(tip: HTMLElement, port: PortTipContent): void {
  const title = document.createElement('strong')
  title.textContent = port.direction + ' · ' + port.label
  const desc = document.createElement('span')
  desc.textContent = port.typeName + ' '
  const dtype = document.createElement('code')
  dtype.textContent = port.codeLabel
  desc.append(dtype)
  tip.replaceChildren(title, desc)
  if (port.hint) {
    const hint = document.createElement('small')
    hint.textContent = port.hint
    tip.append(hint)
  }
  tip.dataset.type = port.typeId
  tip.style.setProperty('--type-color', port.color)
}

function show(event: Event): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  const port = info.get(anchor)
  if (!port || open?.anchor === anchor) return
  close()
  const tip = document.createElement('div')
  tip.className = 'graph-port-tip'
  tip.id = 'starry-port-type-' + ++nextId
  tip.setAttribute('role', 'tooltip')
  renderTip(tip, port)
  document.body.append(tip)
  anchor.setAttribute('aria-describedby', [anchor.getAttribute('aria-describedby'), tip.id].filter(Boolean).join(' '))
  open = { anchor, tip }
  place()
  window.addEventListener('keydown', onEscape, true)
  window.addEventListener('pointerdown', close, true)
  window.addEventListener('resize', reposition)
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('wheel', reposition, { capture: true, passive: true })
}

function leave(event: Event): void {
  const anchor = event.currentTarget
  if (!(anchor instanceof HTMLElement)) return
  if (open?.anchor === anchor && document.activeElement !== anchor) close()
}

function dismiss(event: Event): void {
  if (open?.anchor === event.currentTarget) close()
}

/** 绑定到画布端口按钮的 Vue 自定义指令。 */
export const vPortTip: ObjectDirective<HTMLElement, PortTipContent> = {
  mounted(el, binding) {
    info.set(el, binding.value)
    el.addEventListener('pointerenter', show)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('focus', show)
    el.addEventListener('blur', dismiss)
    el.addEventListener('pointerdown', dismiss)
  },
  updated(el, binding) {
    const previous = info.get(el)
    const port = binding.value
    info.set(el, port)
    if (
      open?.anchor === el &&
      (previous?.typeId !== port.typeId ||
        previous.label !== port.label ||
        previous.direction !== port.direction ||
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
    el.removeEventListener('focus', show)
    el.removeEventListener('blur', dismiss)
    el.removeEventListener('pointerdown', dismiss)
  },
}
