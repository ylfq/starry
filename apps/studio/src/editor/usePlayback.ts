/**
 * 工作室全局动画时钟组合式函数。
 * 所有时间节点共享同一播放位置，以 30fps 节流推进，并自动处理标签页隐藏暂停与系统减少动态偏好；
 * 逐帧时间更新不进入文档状态，避免触发本地保存与撤销历史。
 */

import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

/** 根据当前图是否包含动画节点控制全局时钟播放、暂停与跳转。 */
export function usePlayback(hasTimeNode: Readonly<Ref<boolean>>) {
  const seconds = ref(0)
  const playing = ref(false)
  let frame = 0
  let origin = 0
  let lastFrame = 0

  function stopFrames(): void {
    cancelAnimationFrame(frame)
    frame = 0
  }

  function tick(now: number): void {
    if (!playing.value || document.hidden) return
    if (now - lastFrame >= 1000 / 30 - 1) {
      seconds.value = Math.max(0, (now - origin) / 1000)
      lastFrame = now
    }
    frame = requestAnimationFrame(tick)
  }

  // 重新显示页面时，从暂停位置重建起点，跳过页面隐藏期间的流逝时间
  function sync(): void {
    stopFrames()
    if (!document.hidden && hasTimeNode.value && playing.value) {
      origin = performance.now() - seconds.value * 1000
      lastFrame = 0
      frame = requestAnimationFrame(tick)
    }
  }

  /** 设置播放或暂停状态。 */
  function play(state: boolean): void {
    playing.value = hasTimeNode.value && state
    sync()
  }

  /** 暂停播放并跳转到指定时刻（秒）。 */
  function seek(to: number): void {
    if (!Number.isFinite(to) || to < 0) return
    play(false)
    seconds.value = to
  }

  /** 重置时间至 0，并在存在时间节点且未开启系统减少动态时自动开始播放。 */
  function restart(): void {
    seconds.value = 0
    play(hasTimeNode.value && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }

  watch(hasTimeNode, restart)
  onMounted(() => {
    restart()
    document.addEventListener('visibilitychange', sync)
  })
  onBeforeUnmount(() => {
    stopFrames()
    document.removeEventListener('visibilitychange', sync)
  })

  return { seconds, playing, play, seek, restart }
}
