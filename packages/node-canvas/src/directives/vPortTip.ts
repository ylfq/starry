/**
 * 通用画布端口与属性悬停/聚焦浮层指令（`v-port-tip`）。
 * 底层单例调度、跨缝滑移、淡出桥接与无障碍关联由 `tooltipCoordinator.ts` 统一驱动。
 */

import type { PortTipContent } from '../adapter/CanvasAdapter'
import { createTooltipDirective } from './tooltipCoordinator'

function samePortTip(a: PortTipContent | undefined, b: PortTipContent): boolean {
  if (!a) return false
  return (
    a.typeId === b.typeId &&
    a.typeName === b.typeName &&
    a.codeLabel === b.codeLabel &&
    a.label === b.label &&
    a.color === b.color &&
    a.description === b.description &&
    a.hint === b.hint
  )
}

function renderPortTip(tip: HTMLElement, port: PortTipContent): void {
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

/** 绑定到画布端口按钮或任意属性控件行的 Vue 自定义指令。 */
export const vPortTip = createTooltipDirective<PortTipContent | undefined, PortTipContent>({
  className: 'graph-port-tip',
  idPrefix: 'starry-port-type-',
  gap: 6,
  coldDelayMs: 150,
  warmDelayMs: 35,
  focusDelayMs: 0,
  scrollBehavior: 'reposition',
  normalize: raw => raw ?? null,
  equals: samePortTip,
  render: renderPortTip,
  canShowOnFocus: anchor =>
    !hasActiveEditorFocus(anchor) && (anchor.matches(':focus-visible') || anchor.querySelector(':focus-visible') !== null),
})
