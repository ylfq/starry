<script setup lang="ts">
/**
 * 通用画布内置控制图标组件（纯内联 SVG，零外部图标资源依赖）。
 */

export type CanvasIconName = 'pointer' | 'hand' | 'minus' | 'plus' | 'fit' | 'eye' | 'eye-off' | 'node'

withDefaults(defineProps<{ name: CanvasIconName; size?: number; stroke?: number }>(), {
  size: 16,
  stroke: 1.65,
})

const paths: Record<CanvasIconName, string> = {
  pointer: '<path d="m5 3 14 10-7 1.2-3.4 6.3z"/>',
  hand: '<path d="M8 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v5c0 5-2.5 7-7 7-2.4 0-4-1.2-5.5-3L4 13a1.6 1.6 0 0 1 2.4-2z"/>',
  fit: '<path d="M3 9V4h5m8 0h5v5m0 7v5h-5m-8 0H3v-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off':
    '<path d="m3 3 18 18M9 5.4a12 12 0 0 1 3-.4c6.5 0 10 7 10 7a18 18 0 0 1-3 3.8M6.6 6.6A20 20 0 0 0 2 12s3.5 7 10 7a12 12 0 0 0 5.4-1.4m-7.6-7.8a3 3 0 0 0 4.4 4.4"/>',
  node: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="2.5"/>',
}
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="stroke"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    v-html="paths[name]"
  />
</template>
