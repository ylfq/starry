/**
 * 案例库封面几何体模式管理与 `localStorage` 持久化组合式函数。
 * 支持全局封面几何覆盖、单卡永久自定义封面几何与重置恢复默认配置。
 */

import { computed, ref } from 'vue'
import type { PreviewMode } from '../../gpu/types'
import { isShowcaseId, showcaseCases, showcaseInfo, type ShowcaseId } from '../../showcase'
import { isPreviewMode } from '../preview/PreviewShapes'

const COVER_MODES_STORAGE_KEY = 'starry.showcase.coverModes.v1'

function loadSavedCoverModes(): Partial<Record<ShowcaseId, PreviewMode>> {
  try {
    const raw = localStorage.getItem(COVER_MODES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Partial<Record<ShowcaseId, PreviewMode>> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (isShowcaseId(key) && isPreviewMode(value)) {
        result[key] = value
      }
    }
    return result
  } catch {
    return {}
  }
}

function persistCoverModes(map: Partial<Record<ShowcaseId, PreviewMode>>): void {
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(COVER_MODES_STORAGE_KEY)
    } else {
      localStorage.setItem(COVER_MODES_STORAGE_KEY, JSON.stringify(map))
    }
  } catch {
    /* 无痕或受限存储环境下安全忽略 */
  }
}

/** 管理案例库全局与单卡封面渲染几何体映射及其本地持久化。 */
export function useShowcaseCoverModes() {
  const globalCoverMode = ref<'default' | PreviewMode>('default')
  const customCoverModes = ref<Partial<Record<ShowcaseId, PreviewMode>>>(loadSavedCoverModes())
  const sessionCoverOverrides = ref<Partial<Record<ShowcaseId, PreviewMode>>>({})

  const hasCustomCoverModes = computed(() => Object.keys(customCoverModes.value).length > 0)

  /** 计算全部案例当前生效的封面渲染几何体映射。 */
  const resolvedCardModes = computed<Readonly<Record<ShowcaseId, PreviewMode>>>(() => {
    const result = {} as Record<ShowcaseId, PreviewMode>
    const globalMode = globalCoverMode.value
    for (const item of showcaseCases) {
      result[item.id] =
        globalMode === 'default'
          ? (customCoverModes.value[item.id] ?? item.coverMode)
          : (sessionCoverOverrides.value[item.id] ?? globalMode)
    }
    return result
  })

  function selectGlobalCoverMode(next: 'default' | PreviewMode): void {
    globalCoverMode.value = next
    sessionCoverOverrides.value = {}
  }

  function selectCardCoverMode(id: ShowcaseId, next: PreviewMode): void {
    if (globalCoverMode.value === 'default') {
      const nextMap: Partial<Record<ShowcaseId, PreviewMode>> = { ...customCoverModes.value }
      if (next === showcaseInfo(id).coverMode) {
        delete nextMap[id]
      } else {
        nextMap[id] = next
      }
      customCoverModes.value = nextMap
      persistCoverModes(nextMap)
      return
    }
    sessionCoverOverrides.value = { ...sessionCoverOverrides.value, [id]: next }
  }

  function resetCustomCoverModes(): void {
    globalCoverMode.value = 'default'
    customCoverModes.value = {}
    sessionCoverOverrides.value = {}
    persistCoverModes({})
  }

  return {
    globalCoverMode,
    hasCustomCoverModes,
    resolvedCardModes,
    selectGlobalCoverMode,
    selectCardCoverMode,
    resetCustomCoverModes,
  }
}
