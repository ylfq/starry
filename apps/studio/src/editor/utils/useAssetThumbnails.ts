/**
 * 按需从 `AssetBlobStore` 为一组 `asset:*` 标识生成并托管预览用 ObjectURL 缩略图（自动释放防内存泄漏）。
 */

import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { getAssetBlob } from '../../gpu/assets/AssetBlobStore'

/** 维护一组贴图资产 ID 对应的 ObjectURL 映射表，在列表变动与组件卸载时自动 `revokeObjectURL`。 */
export function useAssetThumbnails(assetIds: Ref<readonly string[]>): Ref<Readonly<Record<string, string>>> {
  const urls = shallowRef<Record<string, string>>({})
  const inflight = new Set<string>()
  let disposed = false

  watch(
    assetIds,
    ids => {
      const wanted = new Set(ids)
      const next: Record<string, string> = { ...urls.value }
      let changed = false

      for (const existingId of Object.keys(next)) {
        if (!wanted.has(existingId)) {
          URL.revokeObjectURL(next[existingId]!)
          delete next[existingId]
          changed = true
        }
      }
      if (changed) {
        urls.value = next
      }

      for (const id of wanted) {
        if (!id.startsWith('asset:') || Object.hasOwn(urls.value, id) || inflight.has(id)) continue
        inflight.add(id)
        void getAssetBlob(id)
          .then(blob => {
            inflight.delete(id)
            if (disposed || !blob || !assetIds.value.includes(id) || Object.hasOwn(urls.value, id)) return
            const url = URL.createObjectURL(blob)
            urls.value = { ...urls.value, [id]: url }
          })
          .catch(() => {
            inflight.delete(id)
          })
      }
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    disposed = true
    for (const url of Object.values(urls.value)) {
      URL.revokeObjectURL(url)
    }
    urls.value = {}
  })

  return urls
}
