<script setup lang="ts">
/**
 * HDR 环境贴图光照强度调节条组件。
 * 统一服务于右侧实时 3D 材质视窗与案例库沉浸预览弹窗，提供拖拽调参、悬停类型说明与一键复位默认值 `1`。
 */

import { vPortTip } from '@starry/node-canvas'
import { computed } from 'vue'
import { buildCustomPropertyTip } from '../../adapters/PortDescriptions'
import Icon from './Icon.vue'
import ScrubNumberField from './ScrubNumberField.vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    inlineLabel?: string
    compact?: boolean
  }>(),
  {
    inlineLabel: 'HDR 环境光',
    compact: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
}>()

const envIntensityTip = buildCustomPropertyTip({
  label: 'HDR 环境光强度',
  typeId: 'scalar',
  description: '调节三维材质预览场景的 IBL 环境贴图辐射强度',
})

const canReset = computed(() => Math.abs(props.modelValue - 1) > 1e-3)
</script>

<template>
  <div class="env-intensity-control" :class="{ compact }">
    <div v-port-tip="envIntensityTip" class="env-scrub-shell">
      <Icon name="sun" :size="compact ? 12 : 13" class="env-sun-icon" />
      <ScrubNumberField
        :value="modelValue"
        label="环境贴图强度"
        :inline-label="inlineLabel"
        :min="0"
        :max="5"
        :step="0.05"
        :soft-range="false"
        show-fill
        aria-label="环境贴图强度"
        @change="emit('update:modelValue', $event)"
      />
    </div>
    <button
      v-if="canReset"
      v-tip="'恢复默认环境贴图强度 (1)'"
      type="button"
      class="env-reset-btn"
      aria-label="恢复默认环境贴图强度"
      @click="emit('update:modelValue', 1)"
    >
      <Icon name="reset" :size="12" />
    </button>
  </div>
</template>

<style scoped>
.env-intensity-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.env-intensity-control.compact {
  gap: 5px;
}
.env-scrub-shell {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 28px;
  font-size: 11.5px;
  --scrub-padding: 0 10px 0 27px;
  --scrub-radius: 5px;
  --scrub-bg: #141c2c;
  --scrub-bg-hover: #1a2539;
  --scrub-border: rgba(148, 174, 214, 0.16);
  --scrub-border-hover: rgba(148, 174, 214, 0.3);
  --scrub-fill: rgba(34, 211, 238, 0.26);
  --scrub-fill-hover: rgba(56, 232, 255, 0.35);
  --scrub-fill-active: rgba(56, 232, 255, 0.44);
  --scrub-label-color: #c9d7ea;
  --scrub-value-color: #f0f8ff;
  --scrub-mono: var(--mono);
}
.env-intensity-control.compact .env-scrub-shell {
  height: 26px;
  font-size: 11px;
  --scrub-padding: 0 9px 0 25px;
  --scrub-radius: 4px;
}
.env-sun-icon {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--accent);
  z-index: 1;
}
.env-reset-btn {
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
.env-intensity-control.compact .env-reset-btn {
  width: 26px;
  height: 26px;
  border-radius: 4px;
}
.env-reset-btn:hover {
  background: var(--raised);
  border-color: var(--accent-border);
  color: #ebfcff;
}
</style>
