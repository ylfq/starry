/**
 * 管理手动总览和滚轮缩放触发的星图过渡。
 * 监听缩放倍率穿越滞回阈值（`GALAXY_SWITCH_ZOOM` / `GALAXY_EXIT_ZOOM`），
 * 使用 `requestAnimationFrame` 三次缓出驱动过渡进度并自动适配系统减少动态偏好。
 */

import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { GALAXY_EXIT_ZOOM, GALAXY_SWITCH_ZOOM } from '../../gpu/galaxy/galaxyField'

const GALAXY_TRANSITION_MS = 240

/** 管理星河宏观视界的进入/退出状态、过渡透明度与缩略图挂起信号。 */
export function useGalaxyTransition(viewportZoom: Readonly<Ref<number>>) {
  const isGalaxyMode = ref(false)
  const galaxyReady = ref(false)
  const galaxyProgress = ref(0)
  let switchRaf = 0
  let overviewZoom = 0

  function cancelSwitchRaf(): void {
    if (switchRaf) {
      cancelAnimationFrame(switchRaf)
      switchRaf = 0
    }
  }

  function animateSwitch(toGalaxy: boolean): void {
    cancelSwitchRaf()
    const target = toGalaxy ? 1 : 0
    const reduced =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    if (reduced || Math.abs(galaxyProgress.value - target) < 0.005) {
      galaxyProgress.value = target
      return
    }
    const from = galaxyProgress.value
    const duration = Math.max(40, GALAXY_TRANSITION_MS * Math.abs(target - from))
    const startTime = performance.now()
    const step = (now: number) => {
      const rawT = Math.max(0, Math.min(1, (now - startTime) / duration))
      const eased = 1 - Math.pow(1 - rawT, 3)
      galaxyProgress.value = rawT >= 1 ? target : from + (target - from) * eased
      if (rawT < 1) {
        switchRaf = requestAnimationFrame(step)
      } else {
        switchRaf = 0
      }
    }
    switchRaf = requestAnimationFrame(step)
  }

  /** G 可在普通编辑倍率下展示小图。继续放大可回到编辑态，缩至远景后重新沿用常规阈值。 */
  function enterOverview(zoom: number): void {
    overviewZoom = zoom
    isGalaxyMode.value = true
  }

  function leaveGalaxy(): void {
    overviewZoom = 0
    isGalaxyMode.value = false
  }

  watch(viewportZoom, (z, previous) => {
    if (z < GALAXY_SWITCH_ZOOM) {
      if (z < previous) enterOverview(0)
      return
    }
    const exitZoom = Math.max(GALAXY_EXIT_ZOOM, overviewZoom * 1.18)
    if (previous < exitZoom && z >= exitZoom) leaveGalaxy()
  })

  onBeforeUnmount(cancelSwitchRaf)

  const worldOpacity = computed(() => 1 - galaxyProgress.value)
  // 首次预编译期间保留节点画布，等星图首帧提交后再一起切换画面与拾取。
  const isGalaxyInteractive = computed(() => isGalaxyMode.value && galaxyReady.value)
  watch(isGalaxyInteractive, animateSwitch)
  const thumbnailsSuspended = computed(() => worldOpacity.value <= 0.02)

  return {
    isGalaxyMode,
    galaxyReady,
    galaxyProgress,
    worldOpacity,
    isGalaxyInteractive,
    thumbnailsSuspended,
    enterOverview,
    leaveGalaxy,
  }
}
