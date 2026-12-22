/**
 * 画布节点编辑态与低缩放「星河宏观视界」之间的平滑过渡动画状态机。
 * 监听缩放倍率穿越滞回阈值（`GALAXY_SWITCH_ZOOM` / `GALAXY_EXIT_ZOOM`），
 * 使用 `requestAnimationFrame` 三次缓出驱动过渡进度并自动适配系统减少动态偏好。
 */

import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { GALAXY_EXIT_ZOOM, GALAXY_SWITCH_ZOOM } from '../../gpu/galaxy/galaxyField'

const GALAXY_TRANSITION_MS = 180

/** 管理星河宏观视界的进入/退出状态、过渡透明度与缩略图挂起信号。 */
export function useGalaxyTransition(viewportZoom: Readonly<Ref<number>>) {
  const isGalaxyMode = ref(false)
  const galaxyProgress = ref(0)
  let switchRaf = 0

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
      const rawT = Math.min(1, (now - startTime) / duration)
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

  watch(viewportZoom, z => {
    if (!isGalaxyMode.value && z < GALAXY_SWITCH_ZOOM) {
      isGalaxyMode.value = true
      animateSwitch(true)
    } else if (isGalaxyMode.value && z >= GALAXY_EXIT_ZOOM) {
      isGalaxyMode.value = false
      animateSwitch(false)
    }
  })

  onBeforeUnmount(cancelSwitchRaf)

  const worldOpacity = computed(() => 1 - galaxyProgress.value)
  const isGalaxyInteractive = computed(() => isGalaxyMode.value)
  const thumbnailsSuspended = computed(() => worldOpacity.value <= 0.02)

  return {
    isGalaxyMode,
    galaxyProgress,
    worldOpacity,
    isGalaxyInteractive,
    thumbnailsSuspended,
  }
}
