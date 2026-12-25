<script setup lang="ts">
/**
 * 框架注释属性编辑面板（选中画布框架时在右侧检查器中展示）。
 * 支持编辑标题（最多 120 字符）、多行纯文本说明（最多 4000 字符）、8 色预设色板与删除框架。
 */

import {
  FRAME_COLOR_PRESETS,
  FRAME_TEXT_MAX_LEN,
  FRAME_TITLE_MAX_LEN,
  type CanvasFrame,
} from '@starry/node-canvas'
import Icon from '../common/Icon.vue'

const props = defineProps<{
  frame: CanvasFrame
}>()

const emit = defineEmits<{
  update: [patch: Partial<Pick<CanvasFrame, 'title' | 'text' | 'color'>>, txKey?: string]
  finish: []
  remove: []
}>()

function onTitleInput(event: Event): void {
  const el = event.currentTarget
  if (!(el instanceof HTMLInputElement)) return
  emit('update', { title: el.value }, `frame-title:${props.frame.id}`)
}

function onTextInput(event: Event): void {
  const el = event.currentTarget
  if (!(el instanceof HTMLTextAreaElement)) return
  emit('update', { text: el.value }, `frame-text:${props.frame.id}`)
}

function onPickColor(hex: string): void {
  emit('update', { color: hex })
  emit('finish')
}
</script>

<template>
  <div class="frame-inspector">
    <div class="frame-head">
      <span class="frame-icon" :style="{ '--frame-color': frame.color }">
        <Icon name="frame" :size="16" />
      </span>
      <div class="frame-head-copy">
        <strong>注释框架</strong>
        <small>{{ Math.round(frame.width) }} × {{ Math.round(frame.height) }} px</small>
      </div>
      <button
        v-tip="'删除框架注释（保留框内节点）'"
        type="button"
        class="frame-del-btn"
        aria-label="删除框架注释"
        @click="emit('remove')"
      >
        <Icon name="trash" :size="14" />
      </button>
    </div>

    <p class="frame-hint">
      拖动框架标题栏可带动框内节点一起移动；按住 <kbd>Alt</kbd> 拖动标题栏仅移动框架本身。双击标题可就地重命名。
    </p>

    <label class="frame-field">
      <span class="field-label">
        标题
        <small>{{ frame.title.length }} / {{ FRAME_TITLE_MAX_LEN }}</small>
      </span>
      <input
        type="text"
        :value="frame.title"
        :maxlength="FRAME_TITLE_MAX_LEN"
        placeholder="输入分组或注释标题…"
        @input="onTitleInput"
        @blur="emit('finish')"
      />
    </label>

    <label class="frame-field">
      <span class="field-label">
        说明正文
        <small>{{ frame.text.length }} / {{ FRAME_TEXT_MAX_LEN }}</small>
      </span>
      <textarea
        rows="6"
        :value="frame.text"
        :maxlength="FRAME_TEXT_MAX_LEN"
        placeholder="记录这段子图的计算原理、参数含义或待办事项…"
        @input="onTextInput"
        @blur="emit('finish')"
      />
    </label>

    <div class="frame-field">
      <span class="field-label">主题色</span>
      <div class="color-swatches" role="radiogroup" aria-label="框架注释主题色">
        <button
          v-for="preset in FRAME_COLOR_PRESETS"
          :key="preset.hex"
          v-tip="preset.label"
          type="button"
          class="swatch-btn"
          :class="{ active: frame.color.toLowerCase() === preset.hex.toLowerCase() }"
          :style="{ '--swatch': preset.hex }"
          :aria-label="preset.label"
          :aria-checked="frame.color.toLowerCase() === preset.hex.toLowerCase()"
          role="radio"
          @click="onPickColor(preset.hex)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.frame-inspector {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.frame-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.frame-icon {
  width: 32px;
  height: 32px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  color: var(--frame-color);
  background: color-mix(in srgb, var(--frame-color) 16%, #0c121e);
  border: 1px solid color-mix(in srgb, var(--frame-color) 42%, transparent);
  flex: none;
}
.frame-head-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.frame-head-copy strong {
  font-size: 13px;
  color: var(--text-1);
}
.frame-head-copy small {
  font: 10.5px var(--mono);
  color: var(--text-3);
}
.frame-del-btn {
  width: 28px;
  height: 28px;
  border-radius: 5px;
  display: grid;
  place-items: center;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
}
.frame-del-btn:hover {
  border-color: rgba(248, 113, 113, 0.45);
  background: rgba(127, 29, 29, 0.28);
  color: #fecaca;
}
.frame-hint {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(148, 174, 214, 0.06);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  line-height: 1.55;
}
.frame-hint kbd {
  padding: 1px 4px;
  border-radius: 3px;
  background: #090e18;
  border: 1px solid var(--border-strong);
  font: 600 10px var(--mono);
  color: var(--text-1);
}
.frame-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 560;
  color: var(--text-2);
}
.field-label small {
  font: 10px var(--mono);
  color: var(--text-3);
}
.frame-field input,
.frame-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: #0c121e;
  color: var(--text-1);
  font: 12px/1.5 inherit;
  outline: none;
  resize: vertical;
}
.frame-field input:focus,
.frame-field textarea:focus {
  border-color: var(--accent-border);
  background: #0f1727;
}
.color-swatches {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 6px;
}
.swatch-btn {
  height: 24px;
  border-radius: 5px;
  border: 1.5px solid color-mix(in srgb, var(--swatch) 55%, transparent);
  background: color-mix(in srgb, var(--swatch) 72%, #0d1320);
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.swatch-btn:hover {
  transform: scale(1.08);
}
.swatch-btn.active {
  border-color: #ffffff;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--swatch) 55%, transparent);
}
</style>
