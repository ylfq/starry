<script setup lang="ts">
/**
 * 统一内联 SVG 线性图标组件。
 * 从 `./iconPaths` 读取 24×24 矢量路径，未知名称回退为 `nodes` 图标。
 */

import { ICON_PATHS } from './iconPaths'

withDefaults(defineProps<{ name: string; size?: number; stroke?: number }>(), { size: 18, stroke: 1.65 })

function iconPath(name: string): string {
  return Object.hasOwn(ICON_PATHS, name) ? ICON_PATHS[name]! : ICON_PATHS.nodes!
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
    v-html="iconPath(name)"
  />
</template>
