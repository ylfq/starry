<script setup lang="ts">
/**
 * 通用画布框架注释渲染层（永远位于连线与节点下方）。
 * - 仅标题栏与八向边缘/角手柄响应指针事件，框内主体保持 `pointer-events: none` 不干扰框选与平移；
 * - 双击标题可就地编辑；低缩放（`< 0.35`）时按反比例放大标题以辅助大图导航。
 */

import { computed, nextTick, ref } from 'vue'
import type { FrameResizeHandle } from '../composables/useCanvasFrames'
import { FRAME_TITLE_MAX_LEN, type CanvasFrame } from '../core/GraphModel'

const props = defineProps<{
  frames: readonly CanvasFrame[]
  selectedFrameId: string
  zoom: number
  rectOf: (frame: CanvasFrame) => { x: number; y: number; width: number; height: number }
  isDragging: (frameId: string) => boolean
}>()

const emit = defineEmits<{
  'begin-move': [event: PointerEvent, frame: CanvasFrame]
  'begin-resize': [event: PointerEvent, frame: CanvasFrame, handle: FrameResizeHandle]
  'select-frame': [id: string]
  'rename-frame': [id: string, title: string]
}>()

const editingId = ref<string | null>(null)
const draftTitle = ref('')
const titleInput = ref<HTMLInputElement[] | HTMLInputElement | null>(null)

const RESIZE_HANDLES: readonly FrameResizeHandle[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

/** 缩放低于 0.35 时按反比例放大框架标题，便于在大图俯瞰时快速定位区域。 */
const titleBoostScale = computed(() => {
  if (props.zoom >= 0.35) return 1
  return Math.min(2.8, 0.35 / Math.max(0.08, props.zoom))
})

async function startInlineEdit(frame: CanvasFrame): Promise<void> {
  editingId.value = frame.id
  draftTitle.value = frame.title
  emit('select-frame', frame.id)
  await nextTick()
  const raw = Array.isArray(titleInput.value) ? titleInput.value[0] : titleInput.value
  raw?.focus()
  raw?.select()
}

function commitInlineEdit(frame: CanvasFrame): void {
  if (editingId.value !== frame.id) return
  const next = draftTitle.value.trim().slice(0, FRAME_TITLE_MAX_LEN)
  editingId.value = null
  if (next !== frame.title) {
    emit('rename-frame', frame.id, next)
  }
}

function cancelInlineEdit(): void {
  editingId.value = null
}
</script>

<template>
  <div class="frame-layer" aria-label="画布框架注释">
    <section
      v-for="frame in frames"
      :key="frame.id"
      class="canvas-frame"
      :data-frame-id="frame.id"
      :class="{
        selected: selectedFrameId === frame.id,
        dragging: isDragging(frame.id),
      }"
      :style="{
        transform: `translate3d(${rectOf(frame).x}px, ${rectOf(frame).y}px, 0)`,
        width: rectOf(frame).width + 'px',
        height: rectOf(frame).height + 'px',
        '--frame-color': frame.color,
      }"
    >
      <header
        class="frame-header"
        @pointerdown="emit('begin-move', $event, frame)"
        @dblclick.stop="startInlineEdit(frame)"
      >
        <input
          v-if="editingId === frame.id"
          ref="titleInput"
          v-model="draftTitle"
          class="frame-title-input"
          :maxlength="FRAME_TITLE_MAX_LEN"
          @pointerdown.stop
          @keydown.enter.prevent="commitInlineEdit(frame)"
          @keydown.escape.prevent="cancelInlineEdit"
          @blur="commitInlineEdit(frame)"
        />
        <strong
          v-else
          class="frame-title"
          :style="titleBoostScale > 1 ? { transform: `scale(${titleBoostScale})` } : undefined"
        >
          {{ frame.title || '未命名注释' }}
        </strong>
      </header>

      <div v-if="frame.text" class="frame-body-text">
        {{ frame.text }}
      </div>

      <span
        v-for="handle in RESIZE_HANDLES"
        :key="handle"
        class="frame-resize-handle"
        :class="`h-${handle}`"
        @pointerdown="emit('begin-resize', $event, frame, handle)"
      />
    </section>
  </div>
</template>

<style scoped>
.frame-layer {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  z-index: -1;
  pointer-events: none;
}
.canvas-frame {
  position: absolute;
  left: 0;
  top: 0;
  box-sizing: border-box;
  border-radius: 10px;
  background: color-mix(in srgb, var(--frame-color) 11%, rgba(11, 16, 28, 0.45));
  border: 1.5px solid color-mix(in srgb, var(--frame-color) 42%, rgba(148, 174, 214, 0.2));
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--frame-color) 25%, rgba(255, 255, 255, 0.04));
  pointer-events: none;
  display: flex;
  flex-direction: column;
}
.canvas-frame.selected {
  border-color: color-mix(in srgb, var(--frame-color) 86%, #ffffff);
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--frame-color) 24%, transparent),
    inset 0 1px 0 color-mix(in srgb, var(--frame-color) 42%, rgba(255, 255, 255, 0.12));
}
.canvas-frame.dragging .frame-header {
  cursor: grabbing;
}
.frame-header {
  flex: none;
  height: 30px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  border-radius: 8.5px 8.5px 0 0;
  background: color-mix(in srgb, var(--frame-color) 20%, rgba(12, 18, 30, 0.72));
  border-bottom: 1px solid color-mix(in srgb, var(--frame-color) 28%, transparent);
  pointer-events: auto;
  cursor: grab;
  user-select: none;
}
.frame-title {
  display: inline-block;
  transform-origin: left center;
  font-size: 12.5px;
  font-weight: 640;
  letter-spacing: 0.02em;
  color: color-mix(in srgb, var(--frame-color) 32%, #f1f7ff);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  text-shadow: 0 1px 3px rgba(5, 8, 15, 0.75);
}
.frame-title-input {
  width: 100%;
  min-width: 60px;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--frame-color) 75%, #38e8ff);
  background: rgba(8, 12, 21, 0.92);
  color: #f3f8ff;
  font: 600 12px/1 inherit;
  outline: none;
}
.frame-body-text {
  padding: 8px 11px;
  font-size: 11.5px;
  line-height: 1.55;
  color: color-mix(in srgb, var(--frame-color) 18%, #bfd0e6);
  white-space: pre-wrap;
  word-break: break-word;
  overflow: hidden;
  pointer-events: none;
}
.frame-resize-handle {
  position: absolute;
  pointer-events: auto;
}
.h-n {
  top: -4px;
  left: 10px;
  right: 10px;
  height: 8px;
  cursor: ns-resize;
}
.h-s {
  bottom: -4px;
  left: 10px;
  right: 10px;
  height: 8px;
  cursor: ns-resize;
}
.h-e {
  right: -4px;
  top: 10px;
  bottom: 10px;
  width: 8px;
  cursor: ew-resize;
}
.h-w {
  left: -4px;
  top: 10px;
  bottom: 10px;
  width: 8px;
  cursor: ew-resize;
}
.h-nw {
  top: -5px;
  left: -5px;
  width: 12px;
  height: 12px;
  cursor: nwse-resize;
}
.h-ne {
  top: -5px;
  right: -5px;
  width: 12px;
  height: 12px;
  cursor: nesw-resize;
}
.h-sw {
  bottom: -5px;
  left: -5px;
  width: 12px;
  height: 12px;
  cursor: nesw-resize;
}
.h-se {
  bottom: -5px;
  right: -5px;
  width: 12px;
  height: 12px;
  cursor: nwse-resize;
}
</style>
