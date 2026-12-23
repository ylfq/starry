/**
 * 三维材质预览的双轴轨道旋转（yaw + pitch）、滚轮缩放（zoom）与键盘微调组合式函数。
 * 供工作室主材质预览（`TexturePreview`）与案例库沉浸预览弹窗（`ShowcaseInspectModal`）共用。
 */

import { ref, type Ref } from 'vue'

/** 轨道姿态变更触发来源，便于调用方精细控制自转启停。 */
export type SphereRotateReason = 'drag-start' | 'drag-move' | 'drag-end' | 'key' | 'wheel' | 'reset'

/** 轨道旋转与缩放控制器配置项。 */
export interface SphereRotationOptions {
  /** 用于指针捕获与换算旋转弧度的容器元素。 */
  container: Ref<HTMLElement | undefined>
  /** 当前是否处于三维预览模式。 */
  enabled: () => boolean
  /** 方向键单次微调弧度，默认 `0.16`。 */
  keyStep?: number
  /** 默认初始水平角（弧度），默认 `0`。 */
  initialYaw?: number
  /** 默认初始俯仰角（弧度），默认 `0.22`。 */
  initialPitch?: number
  /** 可选：读取外部渲染器当前实时水平角（用于自动旋转场景下拖拽/缩放/微调起手零跳变衔接）。 */
  syncYaw?: () => number
  /** 姿态或拖拽态变化时的同步回调。 */
  onChange: (yaw: number, reason: SphereRotateReason, pitch: number, zoom: number) => void
}

const MIN_PITCH = -1.38
const MAX_PITCH = 1.38
const MIN_ZOOM = 0.52
const MAX_ZOOM = 2.4

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** 避免点击或双击视窗内嵌按钮、控件及显式声明 `[data-no-orbit]` 的浮层时被误判为 3D 轨道拖拽。 */
function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button, a, input, select, textarea, [data-no-orbit]'))
}

/** 封装三维视窗双轴指针拖拽、滚轮缩放、双击复位与方向键微调交互。 */
export function useSphereRotation(options: SphereRotationOptions) {
  const defaultYaw = options.initialYaw ?? 0
  const defaultPitch = options.initialPitch ?? 0.22
  const yaw = ref(defaultYaw)
  const pitch = ref(defaultPitch)
  const zoom = ref(1)
  const dragging = ref(false)
  let drag: { x: number; y: number; startYaw: number; startPitch: number; pointerId: number } | null = null

  function pullLiveYaw(): void {
    if (!options.syncYaw) return
    const live = options.syncYaw()
    if (Number.isFinite(live)) yaw.value = live
  }

  /** 重置轨道姿态并清除进行中的指针拖拽状态（可传入目标默认角）。 */
  function reset(notify = false, pose?: { yaw?: number; pitch?: number }): void {
    drag = null
    dragging.value = false
    yaw.value = pose?.yaw ?? defaultYaw
    pitch.value = pose?.pitch ?? defaultPitch
    zoom.value = 1
    if (notify) options.onChange(yaw.value, 'reset', pitch.value, zoom.value)
  }

  /** 直接设定轨道姿态（供外部指令如 MCP 预览视角控制调用）。 */
  function setPose(pose: { yaw?: number | undefined; pitch?: number | undefined; zoom?: number | undefined }): void {
    drag = null
    dragging.value = false
    if (pose.yaw !== undefined && Number.isFinite(pose.yaw)) yaw.value = pose.yaw
    if (pose.pitch !== undefined && Number.isFinite(pose.pitch)) {
      pitch.value = clamp(pose.pitch, MIN_PITCH, MAX_PITCH)
    }
    if (pose.zoom !== undefined && Number.isFinite(pose.zoom)) {
      zoom.value = clamp(pose.zoom, MIN_ZOOM, MAX_ZOOM)
    }
    options.onChange(yaw.value, 'reset', pitch.value, zoom.value)
  }

  /** 按指定水平/俯仰增量旋转模型并通知外部。 */
  function nudge(deltaYaw: number, deltaPitch = 0): void {
    pullLiveYaw()
    yaw.value += deltaYaw
    pitch.value = clamp(pitch.value + deltaPitch, MIN_PITCH, MAX_PITCH)
    options.onChange(yaw.value, 'key', pitch.value, zoom.value)
  }

  function startDrag(event: PointerEvent): void {
    const el = options.container.value
    if (!options.enabled() || event.button !== 0 || !el || isInteractiveTarget(event.target)) return
    pullLiveYaw()
    drag = {
      x: event.clientX,
      y: event.clientY,
      startYaw: yaw.value,
      startPitch: pitch.value,
      pointerId: event.pointerId,
    }
    dragging.value = true
    try {
      el.setPointerCapture(event.pointerId)
    } catch {
      /* 忽略合成或已释放指针的捕获异常 */
    }
    options.onChange(yaw.value, 'drag-start', pitch.value, zoom.value)
  }

  function moveDrag(event: PointerEvent): void {
    const el = options.container.value
    if (!drag || drag.pointerId !== event.pointerId || !el) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    yaw.value = drag.startYaw + (dx * Math.PI * 2) / Math.max(1, el.clientWidth)
    pitch.value = clamp(drag.startPitch + (dy * Math.PI) / Math.max(1, el.clientHeight), MIN_PITCH, MAX_PITCH)
    options.onChange(yaw.value, 'drag-move', pitch.value, zoom.value)
  }

  function endDrag(): void {
    if (!drag) return
    drag = null
    dragging.value = false
    options.onChange(yaw.value, 'drag-end', pitch.value, zoom.value)
  }

  function onWheel(event: WheelEvent): void {
    if (!options.enabled()) return
    event.preventDefault()
    pullLiveYaw()
    const factor = Math.exp(-event.deltaY * 0.0014)
    const next = clamp(Number((zoom.value * factor).toFixed(4)), MIN_ZOOM, MAX_ZOOM)
    if (next !== zoom.value) {
      zoom.value = next
      options.onChange(yaw.value, 'wheel', pitch.value, zoom.value)
    }
  }

  function onDblClick(event?: MouseEvent): void {
    if (!options.enabled() || (event && isInteractiveTarget(event.target))) return
    reset(true)
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!options.enabled()) return
    const step = options.keyStep ?? 0.16
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      nudge(event.key === 'ArrowRight' ? step : -step, 0)
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      nudge(0, event.key === 'ArrowUp' ? step * 0.75 : -step * 0.75)
    }
  }

  return {
    yaw,
    pitch,
    zoom,
    dragging,
    reset,
    setPose,
    nudge,
    startDrag,
    moveDrag,
    endDrag,
    onWheel,
    onDblClick,
    onKeydown,
  }
}
