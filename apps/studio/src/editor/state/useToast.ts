/**
 * 工作室全局轻提示（Toast）状态与定时自动收起组合式函数。
 */

import { onBeforeUnmount, ref } from 'vue'

/** 管理单条底部 Toast 通知消息及自动消失定时器生命周期。 */
export function useToast() {
  const toast = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined

  function notify(message: string): void {
    toast.value = message
    clearTimeout(timer)
    const duration = message.length > 28 ? 5200 : 2600
    timer = setTimeout(() => {
      toast.value = ''
    }, duration)
  }

  onBeforeUnmount(() => clearTimeout(timer))

  return { toast, notify }
}
