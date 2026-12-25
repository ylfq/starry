<script setup lang="ts">
/**
 * 全局色调映射算法与曝光倍率组合控件。
 * 统一服务于主预览面板、放大沉浸检视态及场景视窗工具栏，指向同一个全局偏好设置。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed } from 'vue'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import {
  clampExposure,
  DEFAULT_EXPOSURE,
  EXPOSURE_MAX,
  EXPOSURE_MIN,
  isToneMappingMode,
  TONE_MAPPING_MODES,
  type ToneMappingMode,
} from '../../gpu/types'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'
import StudioSelect, { type StudioSelectOption } from './StudioSelect.vue'

const props = withDefaults(
  defineProps<{
    toneMapping: ToneMappingMode
    exposure: number
    compact?: boolean
    align?: 'left' | 'right'
  }>(),
  {
    compact: false,
    align: 'left',
  },
)

const emit = defineEmits<{
  'update:toneMapping': [value: ToneMappingMode]
  'update:exposure': [value: number]
}>()

const toneMappingTip = buildCustomPropertyTip({
  label: '色调映射',
  typeId: 'enum',
  codeLabel: 'ToneMap',
  color: '#38E8FF',
  description: '全局查看偏好（不写入项目）；对主预览、场景视窗、案例库卡片与 MCP 截图实时生效，关闭材质输出「色调映射」开关时自动忽略',
})

const exposureTip = buildCustomPropertyTip({
  label: '曝光倍率',
  typeId: 'scalar',
  description: '全局预览曝光系数（0.1 ~ 8，默认 1），在不触发着色器重编译的情况下即时调整画面明暗',
})

const options: readonly StudioSelectOption[] = TONE_MAPPING_MODES.map(item => ({
  value: item.id,
  label: item.label,
  description: item.description,
}))

const canResetExposure = computed(() => Math.abs(props.exposure - DEFAULT_EXPOSURE) > 1e-3)

function onToneMappingChange(next: string): void {
  if (isToneMappingMode(next)) {
    emit('update:toneMapping', next)
  }
}

function onExposureChange(next: number): void {
  emit('update:exposure', clampExposure(next))
}
</script>

<template>
  <div class="tone-mapping-control" :class="{ compact }">
    <div v-port-tip="toneMappingTip" class="tm-select-wrap">
      <StudioSelect
        class="tm-select"
        :model-value="toneMapping"
        :options="options"
        aria-label="色调映射算法"
        :align="align"
        :menu-min-width="236"
        :show-trigger-badge="false"
        @change="onToneMappingChange"
      />
    </div>

    <div class="tm-exposure-wrap">
      <div v-port-tip="exposureTip" class="tm-scrub-shell">
        <ScrubNumberField
          :value="exposure"
          label="曝光"
          inline-label="曝光"
          :min="EXPOSURE_MIN"
          :max="EXPOSURE_MAX"
          :step="0.05"
          :soft-range="false"
          show-fill
          aria-label="预览曝光倍率"
          @change="onExposureChange"
        />
      </div>
      <button
        v-if="canResetExposure"
        v-tip="'恢复默认曝光 (1)'"
        type="button"
        class="tm-reset-btn"
        aria-label="恢复默认曝光"
        @click="emit('update:exposure', DEFAULT_EXPOSURE)"
      >
        <Icon name="reset" :size="12" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.tone-mapping-control {
  display: grid;
  grid-template-columns: minmax(108px, 0.95fr) minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tone-mapping-control.compact {
  gap: 5px;
}
.tm-select-wrap {
  min-width: 0;
}
.tm-select {
  width: 100%;
}
.tm-exposure-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.tm-scrub-shell {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 28px;
  font-size: 11.5px;
  --scrub-padding: 0 8px;
  --scrub-radius: 5px;
  --scrub-bg: #141c2c;
  --scrub-bg-hover: #1a2539;
  --scrub-border: rgba(148, 174, 214, 0.16);
  --scrub-border-hover: rgba(148, 174, 214, 0.3);
  --scrub-fill: rgba(251, 191, 36, 0.22);
  --scrub-fill-hover: rgba(251, 191, 36, 0.32);
  --scrub-fill-active: rgba(251, 191, 36, 0.42);
  --scrub-label-color: #c9d7ea;
  --scrub-value-color: #f0f8ff;
  --scrub-mono: var(--mono);
}
.tone-mapping-control.compact .tm-scrub-shell {
  height: 26px;
  font-size: 11px;
  --scrub-radius: 4px;
}
.tm-reset-btn {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
}
.tone-mapping-control.compact .tm-reset-btn {
  width: 26px;
  height: 26px;
  border-radius: 4px;
}
.tm-reset-btn:hover {
  background: var(--raised);
  border-color: var(--accent-border);
  color: #ebfcff;
}
</style>
