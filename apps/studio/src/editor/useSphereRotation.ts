/**
 * 三维球体材质预览的水平偏航角（yaw）拖拽与键盘微调组合式函数。
 * 供工作室主材质预览（`TexturePreview`）与案例库沉浸预览弹窗（`ShowcaseInspectModal`）共用。
 */

import { ref, type Ref } from 'vue'

/** 偏航角变更触发来源，便于调用方精细控制球体自转的启停。 */
export type SphereRotateReason = 'drag-start' | 'drag-move' | 'drag-end' | 'key'

/** 球体旋转控制器配置项。 */
export interface SphereRotationOptions {
  /** 用于指针捕获与换算旋转弧度的容器元素。 */
  container: Ref<HTMLElement | undefined>
  /** 当前是否处于球体预览模式。 */
  enabled: () => boolean
  /** 方向键单次微调弧度，默认 `0.16`。 */
  keyStep?: number
  /** 偏航角或拖拽态变化时的同步回调。 */
  onChange: (yaw: number, reason: SphereRotateReason) => void
}

/** 封装球体水平指针拖拽与左右方向键旋转交互。 */
export function useSphereRotation(options: SphereRotationOptions) {
  const yaw = ref(0)
  const dragging = ref(false)
  let drag: { x: number; startYaw: number; pointerId: number } | null = null

  /** 重置偏航角并清除进行中的指针拖拽状态。 */
  function reset(): void {
    drag = null
    dragging.value = false
    yaw.value = 0
  }

  /** 按指定增量旋转球体并通知外部。 */
  function nudge(delta: number): void {
    yaw.value += delta
    options.onChange(yaw.value, 'key')
  }

  function startDrag(event: PointerEvent): void {
    const el = options.container.value
    if (!options.enabled() || event.button !== 0 || !el) return
    drag = { x: event.clientX, startYaw: yaw.value, pointerId: event.pointerId }
    dragging.value = true
    el.setPointerCapture(event.pointerId)
    options.onChange(yaw.value, 'drag-start')
  }

  function moveDrag(event: PointerEvent): void {
    const el = options.container.value
    if (!drag || drag.pointerId !== event.pointerId || !el) return
    yaw.value = drag.startYaw + ((event.clientX - drag.x) * Math.PI * 2) / Math.max(1, el.clientWidth)
    options.onChange(yaw.value, 'drag-move')
  }

  function endDrag(): void {
    if (!drag) return
    drag = null
    dragging.value = false
    options.onChange(yaw.value, 'drag-end')
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!options.enabled() || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    event.stopPropagation()
    const step = options.keyStep ?? 0.16
    nudge(event.key === 'ArrowRight' ? step : -step)
  }

  return {
    yaw,
    dragging,
    reset,
    nudge,
    startDrag,
    moveDrag,
    endDrag,
    onKeydown,
  }
}
