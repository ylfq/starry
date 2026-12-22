/**
 * 浏览器设备像素比（`devicePixelRatio`）动态变化监听辅助函数。
 * 统一封装跨屏拖动或系统缩放变化时的 `matchMedia('(resolution: ...dppx)')` 重注册与卸载清理逻辑，
 * 供主材质预览画布、节点缩略图表面与案例库网格卡片共用。
 */

/** 启动设备像素比变化监听并返回停止监听的清理函数。 */
export function watchDevicePixelRatio(onChange: (dpr: number) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  let media: MediaQueryList | null = null
  let disposed = false

  const handleChange = (): void => {
    if (disposed) return
    subscribe()
    onChange(window.devicePixelRatio || 1)
  }

  const subscribe = (): void => {
    media?.removeEventListener('change', handleChange)
    media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    media.addEventListener('change', handleChange)
  }

  subscribe()

  return () => {
    disposed = true
    media?.removeEventListener('change', handleChange)
    media = null
  }
}
