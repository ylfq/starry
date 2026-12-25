/**
 * 工作室全局偏好设置持久化组合式函数（环境光强度、色调映射与曝光、实时预览分辨率与烘焙导出分辨率）。
 */

import { ref, watch } from 'vue'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  DEFAULT_TONE_MAPPING,
  EXPOSURE_MAX,
  EXPOSURE_MIN,
  isToneMappingMode,
  type ToneMappingMode,
} from '../../gpu/types'
import {
  ADAPTIVE_RESOLUTION_VALUE,
  isFixedPreviewResolution,
  isPreviewResolutionSetting,
  type FixedPreviewResolution,
  type PreviewResolutionSetting,
} from '../preview/PreviewShapes'

const ENV_INTENSITY_STORAGE_KEY = 'starry.preview.envIntensity.v1'
const TONE_MAPPING_STORAGE_KEY = 'starry.preview.toneMapping.v1'
const EXPOSURE_STORAGE_KEY = 'starry.preview.exposure.v1'
const PREVIEW_RESOLUTION_STORAGE_KEY = 'starry.preview.resolution.v1'
const EXPORT_RESOLUTION_STORAGE_KEY = 'starry.export.resolution.v1'

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* 无痕或受限存储环境下安全忽略 */
  }
}

function loadInitialEnvIntensity(): number {
  const raw = safeGetStorage(ENV_INTENSITY_STORAGE_KEY)
  if (raw !== null) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 10) return parsed
  }
  return 1
}

function loadInitialToneMapping(): ToneMappingMode {
  const raw = safeGetStorage(TONE_MAPPING_STORAGE_KEY)
  if (isToneMappingMode(raw)) return raw
  return DEFAULT_TONE_MAPPING
}

function loadInitialExposure(): number {
  const raw = safeGetStorage(EXPOSURE_STORAGE_KEY)
  if (raw !== null) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= EXPOSURE_MIN && parsed <= EXPOSURE_MAX) {
      return clampExposure(parsed)
    }
  }
  return DEFAULT_EXPOSURE
}

function loadInitialPreviewResolution(): PreviewResolutionSetting {
  const raw = safeGetStorage(PREVIEW_RESOLUTION_STORAGE_KEY)
  if (raw === ADAPTIVE_RESOLUTION_VALUE) return ADAPTIVE_RESOLUTION_VALUE
  if (raw !== null) {
    const parsed = Number(raw)
    if (isPreviewResolutionSetting(parsed)) return parsed
  }
  return ADAPTIVE_RESOLUTION_VALUE
}

function loadInitialExportResolution(): FixedPreviewResolution {
  const raw = safeGetStorage(EXPORT_RESOLUTION_STORAGE_KEY)
  if (raw !== null) {
    const parsed = Number(raw)
    if (isFixedPreviewResolution(parsed)) return parsed
  }
  return 1024
}

/** 读取并自动持久化工作室环境光强度、色调映射/曝光与预览/导出分辨率偏好。 */
export function useStudioPreferences() {
  const envIntensity = ref<number>(loadInitialEnvIntensity())
  const toneMapping = ref<ToneMappingMode>(loadInitialToneMapping())
  const exposure = ref<number>(loadInitialExposure())
  const previewResolution = ref<PreviewResolutionSetting>(loadInitialPreviewResolution())
  const exportResolution = ref<FixedPreviewResolution>(loadInitialExportResolution())

  watch(envIntensity, val => safeSetStorage(ENV_INTENSITY_STORAGE_KEY, String(val)))
  watch(toneMapping, val => safeSetStorage(TONE_MAPPING_STORAGE_KEY, val))
  watch(exposure, val => safeSetStorage(EXPOSURE_STORAGE_KEY, String(clampExposure(val))))
  watch(previewResolution, val => safeSetStorage(PREVIEW_RESOLUTION_STORAGE_KEY, String(val)))
  watch(exportResolution, val => safeSetStorage(EXPORT_RESOLUTION_STORAGE_KEY, String(val)))

  return {
    envIntensity,
    toneMapping,
    exposure,
    previewResolution,
    exportResolution,
  }
}
