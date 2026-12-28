<script lang="ts">
export const SHADER_REF_DRAG_MIME = 'application/x-starry-shader-ref'
</script>

<script setup lang="ts">
/**
 * 3D 预览场景 WebGPU 交互画布组件。
 * 同时服务于 `#scene` 全屏场景视窗（`surfaceSlot = 'viewport'`）与工作台右侧面板的「场景」实时预览（`surfaceSlot = 'preview'`），
 * 共用同一个 `SceneRenderer`，各自保留独立的轨道/平移/缩放相机姿态。
 */

import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { SceneCameraState, ScenePickResult, SceneRenderer } from '../../gpu'

const props = withDefaults(
  defineProps<{
    renderer: SceneRenderer
    surfaceSlot: 'viewport' | 'preview'
    interactivePick?: boolean
    acceptDrops?: boolean
  }>(),
  {
    interactivePick: true,
    acceptDrops: false,
  },
)

const emit = defineEmits<{
  'camera-commit': [state: SceneCameraState]
  pick: [hit: ScenePickResult | null]
  'dblclick-pick': [hit: ScenePickResult | null]
  'drag-shader-hover': [hit: ScenePickResult | null, altKey: boolean]
  'drop-shader-ref': [refId: string, hit: ScenePickResult | null, altKey: boolean]
  'drop-model-file': [file: File]
}>()

const container = ref<HTMLDivElement>()
const canvasEl = ref<HTMLCanvasElement>()
const dragActive = ref(false)
const dragOverKind = ref<'shader' | 'file' | null>(null)

let resizeObserver: ResizeObserver | undefined
let shaderDragOver = false
let pendingDragPick: { clientX: number; clientY: number; altKey: boolean } | null = null
let dragPickRaf = 0
let lastPickedX = Number.NaN
let lastPickedY = Number.NaN
let lastPickedHit: ScenePickResult | null = null
let lastEmittedHit: ScenePickResult | null = null
let lastEmittedAlt = false
let hasEmittedDragHover = false

type DragMode = 'orbit' | 'pan'
let pointerState: {
  pointerId: number
  mode: DragMode
  startX: number
  startY: number
  lastX: number
  lastY: number
  moved: boolean
} | null = null

function syncSize(): void {
  const el = container.value
  const canvas = canvasEl.value
  if (!el || !canvas) return
  const cssW = el.clientWidth
  const cssH = el.clientHeight
  if (cssW <= 0 || cssH <= 0) return
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const maxEdge = props.surfaceSlot === 'preview' ? 1280 : 2048
  const w = Math.max(1, Math.min(maxEdge, Math.round(cssW * dpr)))
  const h = Math.max(1, Math.min(maxEdge, Math.round(cssH * dpr)))
  props.renderer.attachSurface(props.surfaceSlot, canvas, w, h)
}

function clientToNdc(clientX: number, clientY: number): { x: number; y: number } | null {
  const el = container.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const x = ((clientX - rect.left) / rect.width) * 2 - 1
  const y = -(((clientY - rect.top) / rect.height) * 2 - 1)
  return { x, y }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 && event.button !== 1 && event.button !== 2) return
  const mode: DragMode =
    event.button === 1 || event.button === 2 || event.shiftKey ? 'pan' : 'orbit'
  pointerState = {
    pointerId: event.pointerId,
    mode,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    moved: false,
  }
  dragActive.value = true
  container.value?.setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!pointerState || pointerState.pointerId !== event.pointerId) return
  const dx = event.clientX - pointerState.lastX
  const dy = event.clientY - pointerState.lastY
  pointerState.lastX = event.clientX
  pointerState.lastY = event.clientY

  if (!pointerState.moved && Math.hypot(event.clientX - pointerState.startX, event.clientY - pointerState.startY) >= 4) {
    pointerState.moved = true
  }

  const cam = props.renderer.getCamera(props.surfaceSlot)
  if (pointerState.mode === 'orbit') {
    props.renderer.setCamera(props.surfaceSlot, {
      yaw: cam.yaw - dx * 0.0075,
      pitch: Math.max(-1.45, Math.min(1.45, cam.pitch + dy * 0.0075)),
    })
  } else {
    // 沿当前相机右向量与上向量平移观察目标点
    const panScale = cam.distance * 0.0018
    const cosY = Math.cos(cam.yaw)
    const sinY = Math.sin(cam.yaw)
    const cosP = Math.cos(cam.pitch)
    const sinP = Math.sin(cam.pitch)
    // 右向量 (cosY, 0, sinY)，相机上向量近似 (-sinY*sinP, cosP, cosY*sinP)
    const rightX = cosY
    const rightZ = sinY
    const upX = sinY * sinP
    const upY = cosP
    const upZ = -cosY * sinP
    props.renderer.setCamera(props.surfaceSlot, {
      target: [
        cam.target[0] + (-dx * rightX + dy * upX) * panScale,
        cam.target[1] + dy * upY * panScale,
        cam.target[2] + (-dx * rightZ + dy * upZ) * panScale,
      ],
    })
  }
}

function onPointerUp(event: PointerEvent): void {
  if (!pointerState || pointerState.pointerId !== event.pointerId) return
  const wasMoved = pointerState.moved
  const btn = event.button
  pointerState = null
  dragActive.value = false
  if (wasMoved) {
    emit('camera-commit', props.renderer.getCamera(props.surfaceSlot))
    return
  }
  if (btn === 0 && props.interactivePick) {
    const ndc = clientToNdc(event.clientX, event.clientY)
    if (ndc) {
      emit('pick', props.renderer.pickAtNdc(ndc.x, ndc.y, props.surfaceSlot))
    }
  }
}

function onPointerCancel(): void {
  pointerState = null
  dragActive.value = false
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  lastPickedX = Number.NaN
  lastPickedY = Number.NaN
  const cam = props.renderer.getCamera(props.surfaceSlot)
  const factor = Math.exp(Math.max(-160, Math.min(160, event.deltaY)) * 0.0016)
  props.renderer.setCamera(props.surfaceSlot, {
    distance: Math.max(0.25, Math.min(40, cam.distance * factor)),
  })
  emit('camera-commit', props.renderer.getCamera(props.surfaceSlot))
}

function onDblClick(event: MouseEvent): void {
  if (!props.interactivePick) {
    emit('dblclick-pick', null)
    return
  }
  const ndc = clientToNdc(event.clientX, event.clientY)
  if (!ndc) return
  emit('dblclick-pick', props.renderer.pickAtNdc(ndc.x, ndc.y, props.surfaceSlot))
}

function isSamePick(a: ScenePickResult | null, b: ScenePickResult | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.modelId === b.modelId && a.meshPath === b.meshPath && a.slotKey === b.slotKey
}

function emitDragHoverIfChanged(hit: ScenePickResult | null, altKey: boolean): void {
  if (hasEmittedDragHover && isSamePick(lastEmittedHit, hit) && lastEmittedAlt === altKey) return
  hasEmittedDragHover = true
  lastEmittedHit = hit
  lastEmittedAlt = altKey
  emit('drag-shader-hover', hit, altKey)
}

function flushPendingDragPick(): void {
  dragPickRaf = 0
  const pending = pendingDragPick
  pendingDragPick = null
  if (!pending || !shaderDragOver) return

  let hit = lastPickedHit
  if (pending.clientX !== lastPickedX || pending.clientY !== lastPickedY) {
    lastPickedX = pending.clientX
    lastPickedY = pending.clientY
    const ndc = clientToNdc(pending.clientX, pending.clientY)
    hit = ndc ? props.renderer.pickAtNdc(ndc.x, ndc.y, props.surfaceSlot) : null
    lastPickedHit = hit
  }
  emitDragHoverIfChanged(hit, pending.altKey)
}

function clearShaderDragHover(): void {
  if (dragPickRaf) {
    window.cancelAnimationFrame(dragPickRaf)
    dragPickRaf = 0
  }
  pendingDragPick = null
  shaderDragOver = false
  lastPickedX = Number.NaN
  lastPickedY = Number.NaN
  lastPickedHit = null
  if (hasEmittedDragHover) {
    hasEmittedDragHover = false
    lastEmittedHit = null
    lastEmittedAlt = false
    emit('drag-shader-hover', null, false)
  }
}

function onDragOver(event: DragEvent): void {
  if (!props.acceptDrops || !event.dataTransfer) return
  const hasShader = event.dataTransfer.types.includes(SHADER_REF_DRAG_MIME)
  const hasFiles = event.dataTransfer.types.includes('Files')
  if (!hasShader && !hasFiles) return
  event.preventDefault()
  event.dataTransfer.dropEffect = hasShader ? 'link' : 'copy'
  dragOverKind.value = hasShader ? 'shader' : 'file'

  if (!hasShader) return
  shaderDragOver = true
  const nextPos = {
    clientX: event.clientX,
    clientY: event.clientY,
    altKey: event.altKey,
  }
  // 鼠标停驻（坐标未变）时跳过 Raycaster 重复计算，仅在 Alt 状态变化时即时刷新线框目标
  if (
    hasEmittedDragHover &&
    !dragPickRaf &&
    nextPos.clientX === lastPickedX &&
    nextPos.clientY === lastPickedY
  ) {
    if (nextPos.altKey !== lastEmittedAlt) {
      emitDragHoverIfChanged(lastPickedHit, nextPos.altKey)
    }
    return
  }
  pendingDragPick = nextPos
  if (!hasEmittedDragHover && !dragPickRaf) {
    flushPendingDragPick()
  } else if (!dragPickRaf) {
    dragPickRaf = window.requestAnimationFrame(flushPendingDragPick)
  }
}

function onDragLeave(event: DragEvent): void {
  const el = container.value
  if (el && event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) {
    return
  }
  dragOverKind.value = null
  clearShaderDragHover()
}

function onDrop(event: DragEvent): void {
  dragOverKind.value = null
  clearShaderDragHover()
  if (!props.acceptDrops || !event.dataTransfer) return
  event.preventDefault()

  const refId = event.dataTransfer.getData(SHADER_REF_DRAG_MIME)
  if (refId) {
    const ndc = clientToNdc(event.clientX, event.clientY)
    const hit = ndc ? props.renderer.pickAtNdc(ndc.x, ndc.y, props.surfaceSlot) : null
    emit('drop-shader-ref', refId, hit, event.altKey)
    return
  }

  const file = event.dataTransfer.files?.[0]
  if (file && /\.(glb|gltf)$/i.test(file.name)) {
    emit('drop-model-file', file)
  }
}

function onWindowDragEnd(): void {
  dragOverKind.value = null
  clearShaderDragHover()
}

function onWindowAltKeyChange(event: KeyboardEvent): void {
  if (!shaderDragOver || event.key !== 'Alt' || !hasEmittedDragHover) return
  const nextAlt = event.type === 'keydown' ? true : event.altKey
  if (pendingDragPick) {
    pendingDragPick = { ...pendingDragPick, altKey: nextAlt }
  } else {
    emitDragHoverIfChanged(lastPickedHit, nextAlt)
  }
}

onMounted(() => {
  resizeObserver = new ResizeObserver(() => syncSize())
  if (container.value) resizeObserver.observe(container.value)
  syncSize()
  if (props.acceptDrops) {
    window.addEventListener('dragend', onWindowDragEnd)
    window.addEventListener('keydown', onWindowAltKeyChange)
    window.addEventListener('keyup', onWindowAltKeyChange)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('dragend', onWindowDragEnd)
  window.removeEventListener('keydown', onWindowAltKeyChange)
  window.removeEventListener('keyup', onWindowAltKeyChange)
  clearShaderDragHover()
  resizeObserver?.disconnect()
  resizeObserver = undefined
  props.renderer.detachSurface(props.surfaceSlot, canvasEl.value)
})
</script>

<template>
  <div
    ref="container"
    class="scene-viewport-canvas"
    :class="{
      dragging: dragActive,
      'drop-over': dragOverKind === 'file',
      'shader-drag-over': dragOverKind === 'shader',
    }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @lostpointercapture="onPointerCancel"
    @contextmenu.prevent
    @wheel="onWheel"
    @dblclick="onDblClick"
    @dragenter="onDragOver"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <canvas ref="canvasEl" />
  </div>
</template>

<style scoped>
.scene-viewport-canvas {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  background: radial-gradient(circle at 50% 45%, #111827 0%, #070a10 100%);
}
.scene-viewport-canvas.dragging {
  cursor: grabbing;
}
.scene-viewport-canvas.drop-over {
  box-shadow: inset 0 0 0 2px rgba(56, 232, 255, 0.7);
}
.scene-viewport-canvas.shader-drag-over {
  box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0.45);
}
.scene-viewport-canvas canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
