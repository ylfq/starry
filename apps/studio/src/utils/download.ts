/**
 * 浏览器端纯文件下载与安全文件名清洗工具（零业务依赖）。
 */

/** 将项目/资产名称清洗为跨平台安全的文件名前缀。 */
export function sanitizeFileStem(name: string, fallback = 'starry_material'): string {
  const cleaned = name.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_')
  return cleaned || fallback
}

/** 将二进制或文本 `Blob` 触发为浏览器文件下载，并在延迟后释放 Object URL。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1800)
}

/** 将文本内容包装为指定 MIME 类型的 `Blob` 并触发下载。 */
export function downloadTextFile(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([text], { type: mime }), filename)
}
