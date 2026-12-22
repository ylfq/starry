/**
 * 通用 UI 悬停与聚焦浮层指令（`v-tip`），用于全面替代浏览器原生 `title` 提示。
 * 底层单例调度、跨缝滑移、淡出桥接与无障碍关联由 `tooltipCoordinator.ts` 统一驱动。
 */

import { createTooltipDirective, type TooltipPlacement } from './tooltipCoordinator'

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
  readonly placement?: TooltipPlacement | undefined
}

/** `v-tip` 指令接受的绑定值类型。 */
export type UiTipValue = string | UiTipSpec | null | undefined

/** 识别纯文本末尾标准键盘快捷键标记，如 `(Ctrl+Z)`、`([)`、`(G)`、`(?)`、`(Space)`。 */
const TRAILING_SHORTCUT_RE =
  /^(.*?)\s*\(((?:(?:Ctrl|Shift|Alt|Cmd|Meta)\+)*(?:[A-Z]|Space|Esc|Enter|Tab|Del|Backspace|\[|\]|\/|\?|\+|-))\)$/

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

function sameTipSpec(a: UiTipSpec | undefined, b: UiTipSpec): boolean {
  if (!a) return false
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

function isTextEditable(el: HTMLElement): boolean {
  return (
    el.matches('input, textarea, select') &&
    !el.matches('input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"]')
  )
}

/** 绑定到任意按钮、徽章、控件或列表项的自定义 UI 悬停提示指令。 */
export const vTip = createTooltipDirective<UiTipValue, UiTipSpec>({
  className: 'starry-tip',
  idPrefix: 'starry-ui-tip-',
  gap: 8,
  coldDelayMs: 240,
  warmDelayMs: 45,
  focusDelayMs: 90,
  scrollBehavior: 'dismiss',
  dismissOnDragStart: true,
  stripNativeTitle: true,
  normalize: normalizeTipValue,
  equals: sameTipSpec,
  render: renderTipContent,
  getPlacement: spec => spec.placement ?? 'auto',
  canShowOnFocus: anchor => !isTextEditable(anchor) && anchor.matches(':focus-visible'),
})
