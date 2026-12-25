/**
 * 工作室顶层视图路由（节点编辑台 `studio` ↔ 预览场景 `scene` ↔ 案例库 `showcase`）。
 * 通过 URL Hash（`#scene` / `#showcase`）双向同步浏览历史，并在切回编辑台时触发画布自适应缩放回调。
 */

import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

/** 顶层应用视图类型。 */
export type StudioView = 'studio' | 'scene' | 'showcase'

/** 管理顶层 Hash 路由切换与浏览器前进/后退同步。 */
export function useStudioView(options: { onSwitchView?: (next: StudioView) => void; onReturnToStudio?: () => void } = {}) {
  const readHashView = (): StudioView => {
    if (window.location.hash === '#showcase') return 'showcase'
    if (window.location.hash === '#scene') return 'scene'
    return 'studio'
  }
  const view = ref<StudioView>(readHashView())

  function syncFromLocation(): void {
    const next = readHashView()
    if (view.value !== next) {
      options.onSwitchView?.(next)
      view.value = next
      if (next === 'studio') {
        void nextTick(() => options.onReturnToStudio?.())
      }
    }
  }

  function switchView(next: StudioView): void {
    if (view.value === next) return
    options.onSwitchView?.(next)
    view.value = next
    const targetHash = next === 'showcase' ? '#showcase' : next === 'scene' ? '#scene' : ''
    if (window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash || window.location.pathname + window.location.search)
    }
    if (next === 'studio') {
      void nextTick(() => options.onReturnToStudio?.())
    }
  }

  onMounted(() => {
    window.addEventListener('hashchange', syncFromLocation)
    window.addEventListener('popstate', syncFromLocation)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('hashchange', syncFromLocation)
    window.removeEventListener('popstate', syncFromLocation)
  })

  return { view, switchView }
}
