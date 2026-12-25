/**
 * 工作室全局键盘快捷键组合式函数。
 * 统一处理撤销/重做、全选、聚焦节点库、删除节点、画布适应窗口、帮助对话框及退出大图展开。
 */

import { onBeforeUnmount, onMounted } from 'vue'

/** 工作室全局快捷键所需的外部状态判断与操作回调。 */
export interface StudioShortcutOptions {
  isActive: () => boolean
  onEscape: () => void
  onUndo: () => void
  onRedo: () => void
  onSelectAll: () => void
  onGroupFrame?: () => void
  onFocusLibrary: () => void
  onRemove: (shiftKey?: boolean) => void
  onFit: () => void
  onOpenHelp: () => void
  onToggleLibrary?: () => void
  onToggleInspector?: () => void
  onToggleGalaxy?: () => void
}

/** 挂载并自动清理工作室全局快捷键监听。 */
export function useStudioShortcuts(options: StudioShortcutOptions): void {
  function handleKeydown(event: KeyboardEvent): void {
    if (!options.isActive() || document.querySelector('dialog[open]')) return
    if (event.key === 'Escape') {
      options.onEscape()
      return
    }
    // 展开大图预览等非原生 `<dialog>` 的模态浮层开启时，拦截其余画布快捷键（避免按 Delete 静默删节点或折叠侧栏）
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
    if (event.target instanceof HTMLElement && event.target.matches('input, select, textarea')) return
    const key = event.key.toLowerCase()
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' || key === 'y') {
        event.preventDefault()
        if (key === 'y' || event.shiftKey) options.onRedo()
        else options.onUndo()
      } else if (key === 'a') {
        event.preventDefault()
        options.onSelectAll()
      } else if (key === 'g') {
        event.preventDefault()
        options.onGroupFrame?.()
      }
      return
    }
    if (event.altKey) return
    if (key === '/' || key === 'a') {
      event.preventDefault()
      options.onFocusLibrary()
    } else if (key === 'delete' || key === 'backspace') {
      event.preventDefault()
      options.onRemove(event.shiftKey)
    } else if (key === 'f') {
      options.onFit()
    } else if (key === 'g') {
      options.onToggleGalaxy?.()
    } else if (event.key === '[') {
      options.onToggleLibrary?.()
    } else if (event.key === ']') {
      options.onToggleInspector?.()
    } else if (key === '?') {
      options.onOpenHelp()
    }
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
}
