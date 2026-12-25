<script setup lang="ts">
/**
 * 繁星（Starry）「星座星河」实时动态 WebGPU 叠加渲染层。
 *
 * 共享 GPUContext 绘制程序化星云、视差星尘、有向连线和节点星。
 * 仅真实节点可拾取，DOM 注记与 GPU 共用投影。退出过渡完成后停止绘制。
 */

import type { CanvasFrame, NodeRenderMeta, Point } from '@starry/node-canvas'
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { layoutStarLabels } from '../../editor/canvas/galaxyLabels'
import { watchDevicePixelRatio } from '../../editor/preview/useDevicePixelRatio'
import {
  buildGalaxyField,
  computeStarZoomScale,
  GalaxyGpuRenderer,
  gpuServiceKey,
  type GalaxyField,
  type GalaxyStar,
} from '../../gpu'
import type { Graph } from '../../graph'

const props = defineProps<{
  graph: Graph
  frames?: readonly CanvasFrame[] | undefined
  metaById: ReadonlyMap<string, NodeRenderMeta>
  bounds: { readonly width: number; readonly height: number }
  offset: Point
  zoom: number
  /** 通过快捷键或缩放请求进入星图。 */
  active: boolean
  /** 整层统一过渡不透明度进度（`0` = 节点编辑态，`1` = 星图态）。 */
  progress: number
  selected: string
  selectedIds: ReadonlySet<string>
}>()

const ready = defineModel<boolean>('ready', { required: true })

const emit = defineEmits<{
  select: [id: string]
  'clear-selection': []
  'focus-star': [worldPt: Point]
  'exit-galaxy': []
}>()

const injectedGpu = inject(gpuServiceKey)
if (!injectedGpu) throw new Error('缺少 GPUService 上下文')
const gpuRenderer = new GalaxyGpuRenderer(injectedGpu.ctx)

const canvasEl = ref<HTMLCanvasElement | null>(null)
const atNativeResolution = ref(false)
const pointer = shallowRef<Point | null>(null)

const isVisible = computed(() => props.active || props.progress > 0.002)
const isInteractive = computed(() => props.active && ready.value)

// 编辑态惰性取值。快捷键取景、绘制、命中和注记共享同一组卡片中心。
const scene = computed(() => buildGalaxyField(props.graph, props.metaById))
const field = computed<GalaxyField | null>(() => isVisible.value ? scene.value : null)

// Shift + 滚轮及阻尼平移时指针可以完全静止，命中结果仍随视口改变。
const hoveredStar = computed(() => pointer.value ? hitTestStar(pointer.value.x, pointer.value.y) : null)
const layout = computed(() => field.value ? layoutStarLabels(field.value, props, hoveredStar.value?.id ?? null) : null)
const visibleLabels = computed(() => layout.value?.labels ?? [])
const tooltipBox = computed(() => layout.value?.tooltip)

/** 星河俯瞰态下同步展示的框架注释区域标题，辅助大图宏观定位。 */
const visibleFrameLabels = computed(() => {
  const list = props.frames ?? []
  if (!list.length) return []
  const w = props.bounds.width
  const h = props.bounds.height
  const ox = props.offset.x
  const oy = props.offset.y
  const z = props.zoom
  const items: { id: string; title: string; x: number; y: number; color: string }[] = []
  for (const f of list) {
    if (!f.title.trim()) continue
    const sx = (f.x + f.width * 0.5) * z + ox
    const sy = f.y * z + oy - 10
    if (sx < -180 || sx > w + 180 || sy < -40 || sy > h + 40) continue
    items.push({ id: f.id, title: f.title, x: sx, y: sy, color: f.color })
  }
  return items
})

// ── WebGPU 按需节流 rAF 调度与同帧 DOM 文字零延迟锁步同步 ──
const GALAXY_IDLE_INTERVAL_MS = 1000 / 30 - 1
const GALAXY_ACTIVE_INTERVAL_MS = 1000 / 60 - 1
/** 优先为高分屏保留细线和星芒。持续掉帧时，本次星图退回较低的像素预算。 */
const GALAXY_MAX_PIXELS = 5_400_000
const GALAXY_LOW_PIXELS = 2_200_000

let rafId = 0
let pixelBudget = GALAXY_MAX_PIXELS
let slowFrames = 0
let reducedMotion = false
let pageHidden = false
let lastDrawMs = 0
let lastViewportMutationMs = 0
let lastDrawnOx = Number.NaN
let lastDrawnOy = Number.NaN
let lastDrawnZoom = Number.NaN
let lastDrawnW = Number.NaN
let lastDrawnH = Number.NaN

function drawFrame(nowMs: number): void {
  const data = field.value
  if (!data || !canvasEl.value) return

  const w = Math.max(1, props.bounds.width)
  const h = Math.max(1, props.bounds.height)
  const nativeDpr = window.devicePixelRatio || 1
  const targetDpr = Math.min(2, nativeDpr)
  // 避开首帧编译和按需绘制产生的间隔。保持单向降档，避免频繁重建渲染目标。
  const highRes = w * h * targetDpr ** 2 > GALAXY_LOW_PIXELS
  const slow = highRes && isInteractive.value && !reducedMotion && nowMs - lastDrawMs > 45
  slowFrames = slow ? slowFrames + 1 : 0
  if (slowFrames === 8) pixelBudget = GALAXY_LOW_PIXELS
  lastDrawMs = nowMs
  lastDrawnOx = props.offset.x
  lastDrawnOy = props.offset.y
  lastDrawnZoom = props.zoom
  lastDrawnW = w
  lastDrawnH = h

  const maxDprForBudget = Math.sqrt(pixelBudget / (w * h))
  const dpr = Math.max(0.75, Math.min(targetDpr, maxDprForBudget))
  // 着色器已按物理像素做抗锯齿。原生分辨率下避免分数布局导致浏览器再次平滑星点。
  atNativeResolution.value = dpr === nativeDpr
  gpuRenderer.setCanvas(canvasEl.value)
  const drawn = gpuRenderer.render(
    {
      field: data,
      width: w,
      height: h,
      dpr,
      offset: props.offset,
      zoom: props.zoom,
      timeSec: reducedMotion ? 2.4 : nowMs * 0.001,
      selectedIds: props.selectedIds,
    },
    () => {
      // 异步 WGSL 预编译完成后立即唤醒重绘首帧
      lastDrawMs = 0
      if (isVisible.value && !pageHidden) scheduleLoop()
    },
  )
  if (drawn && !ready.value) ready.value = true
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function scheduleLoop(): void {
  stopLoop()
  if (!isVisible.value || pageHidden) return
  if (reducedMotion) {
    rafId = requestAnimationFrame(now => {
      rafId = 0
      drawFrame(now)
    })
    return
  }
  const tick = (now: number) => {
    if (!isVisible.value || pageHidden) {
      rafId = 0
      return
    }
    // 视口平移/缩放激活期交由 post watcher 负责同帧唯一一次锁步重绘，避免单帧双次提交 WebGPU 渲染；
    // 静态凝视期则自动节流至 30fps，在高刷屏上大幅降低 GPU 持续占用
    const cameraActive = now - lastViewportMutationMs < 90
    const minInterval = cameraActive ? GALAXY_ACTIVE_INTERVAL_MS + 6 : GALAXY_IDLE_INTERVAL_MS
    if (lastDrawMs === 0 || now - lastDrawMs >= minInterval) {
      drawFrame(now)
    }
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

function hitTestStar(localX: number, localY: number): GalaxyStar | null {
  const data = field.value
  if (!data || !isInteractive.value) return null
  const ox = props.offset.x
  const oy = props.offset.y
  const z = props.zoom
  const hitR = Math.max(13, 16 * computeStarZoomScale(z))
  let best: GalaxyStar | null = null
  let bestDist2 = hitR * hitR
  for (let i = 0; i < data.stars.length; i++) {
    const s = data.stars[i]!
    const sx = s.worldX * z + ox
    const sy = s.worldY * z + oy
    const dx = localX - sx
    const dy = localY - sy
    const d2 = dx * dx + dy * dy
    if (d2 < bestDist2) {
      bestDist2 = d2
      best = s
    }
  }
  return best
}

function handleSurfacePointerMove(localPt: Point): void {
  const last = pointer.value
  if (last && Math.abs(localPt.x - last.x) + Math.abs(localPt.y - last.y) < 1.5) return
  pointer.value = localPt
}

function handleSurfacePointerLeave(): void {
  pointer.value = null
}

function handleSurfaceClick(localPt: Point): boolean {
  if (!isInteractive.value) return false
  const hit = hitTestStar(localPt.x, localPt.y)
  if (!hit) {
    if (props.selected || props.selectedIds.size > 0) {
      emit('clear-selection')
    }
    return false
  }
  emit('select', hit.id)
  return true
}

function handleSurfaceDblClick(localPt: Point): boolean {
  if (!isInteractive.value) return false
  const hit = hitTestStar(localPt.x, localPt.y)
  if (hit) {
    emit('select', hit.id)
    emit('focus-star', { x: hit.worldX, y: hit.worldY })
    return true
  }
  emit('exit-galaxy')
  return true
}

defineExpose({
  getFieldBounds: () => scene.value.bounds,
  handleSurfacePointerMove,
  handleSurfacePointerLeave,
  handleSurfaceClick,
  handleSurfaceDblClick,
})

watch(canvasEl, el => {
  gpuRenderer.setCanvas(el)
  if (el && isVisible.value) scheduleLoop()
})

watch([() => props.bounds, isInteractive], handleSurfacePointerLeave)

watch(isVisible, visible => {
  if (!visible) {
    ready.value = false
    pixelBudget = GALAXY_MAX_PIXELS
    slowFrames = 0
    stopLoop()
    gpuRenderer.setCanvas(null)
    return
  }
  scheduleLoop()
})

watch(
  [
    () => props.offset,
    () => props.zoom,
    () => props.bounds,
    field,
    () => props.selectedIds,
    () => injectedGpu.ctx.status.value,
  ],
  () => {
    if (!isVisible.value) return
    // 视口平移/缩放或尺寸变化时在浏览器绘制前立即执行当帧唯一一次同步重绘，既保证文字与恒星零延迟锁步又杜绝同帧双绘
    const viewOutOfSync =
      props.offset.x !== lastDrawnOx ||
      props.offset.y !== lastDrawnOy ||
      props.zoom !== lastDrawnZoom ||
      Math.max(1, props.bounds.width) !== lastDrawnW ||
      Math.max(1, props.bounds.height) !== lastDrawnH
    if (viewOutOfSync && !pageHidden) {
      const now = performance.now()
      lastViewportMutationMs = now
      if (reducedMotion) stopLoop()
      drawFrame(now)
      return
    }
    if (reducedMotion || !rafId) scheduleLoop()
  },
  { flush: 'post' },
)

function onVisibilityChange(): void {
  pageHidden = document.hidden
  if (pageHidden) stopLoop()
  else if (isVisible.value) scheduleLoop()
}

let motionQuery: MediaQueryList | null = null
let stopWatchDpr: (() => void) | undefined
function onMotionChange(e: MediaQueryListEvent): void {
  reducedMotion = e.matches
  if (isVisible.value) scheduleLoop()
}

onMounted(() => {
  pageHidden = document.hidden
  stopWatchDpr = watchDevicePixelRatio(scheduleLoop)
  motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
  reducedMotion = motionQuery?.matches ?? false
  motionQuery?.addEventListener('change', onMotionChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (isVisible.value) scheduleLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  stopWatchDpr?.()
  gpuRenderer.dispose()
  motionQuery?.removeEventListener('change', onMotionChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    v-if="isVisible"
    class="starry-galaxy-layer"
    :style="{ opacity: progress }"
    aria-hidden="true"
  >
    <canvas
      ref="canvasEl"
      class="starry-galaxy-canvas"
      :style="{ imageRendering: atNativeResolution ? 'pixelated' : 'auto' }"
    />

    <div v-if="visibleFrameLabels.length > 0" class="star-frame-labels">
      <span
        v-for="fl in visibleFrameLabels"
        :key="fl.id"
        class="star-frame-label"
        :style="{
          transform: `translate3d(${fl.x}px, ${fl.y}px, 0) translate(-50%, -100%)`,
          '--frame-tint': fl.color,
        }"
      >
        {{ fl.title }}
      </span>
    </div>

    <div v-if="visibleLabels.length > 0" class="star-anchor-labels">
      <span
        v-for="lbl in visibleLabels"
        :key="lbl.star.id"
        class="star-anchor-label"
        :class="[lbl.star.role, { selected: lbl.selected }]"
        :style="{
          transform: `translate3d(${lbl.x}px, ${lbl.y}px, 0)`,
          width: lbl.width + 'px',
          '--lbl-tint': lbl.star.colorHex,
        }"
      >
        {{ lbl.star.title }}
      </span>
    </div>

    <div
      v-if="hoveredStar && tooltipBox"
      class="star-tooltip"
      :style="{
        transform: `translate3d(${tooltipBox.x}px, ${tooltipBox.y}px, 0)`,
        width: tooltipBox.width + 'px',
        '--star-color': hoveredStar.colorHex,
      }"
    >
      <div class="star-tooltip-card">
        <span class="star-tooltip-accent" aria-hidden="true" />
        <div class="star-tooltip-body">
          <div class="star-tooltip-top">
            <strong class="star-tooltip-title">{{ hoveredStar.title }}</strong>
            <span class="star-tooltip-orbit">
              <b>{{ hoveredStar.degree }}</b>
              <span>条星轨</span>
            </span>
          </div>
          <span v-if="hoveredStar.subtitle" class="star-tooltip-sub">{{ hoveredStar.subtitle }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.starry-galaxy-layer {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  overflow: hidden;
}
.starry-galaxy-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.star-frame-labels {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.star-frame-label {
  position: absolute;
  left: 0;
  top: 0;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--frame-tint) 16%, rgba(8, 13, 24, 0.78));
  border: 1px solid color-mix(in srgb, var(--frame-tint) 42%, transparent);
  color: color-mix(in srgb, var(--frame-tint) 35%, #edf6ff);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.star-anchor-labels {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.star-anchor-label {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  letter-spacing: 0.045em;
  text-align: center;
  color: color-mix(in srgb, var(--lbl-tint) 7%, #deedff);
  text-shadow:
    0 1px 2px #000b25,
    0 0 4px #001333,
    0 0 9px #000e2b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.star-anchor-label.output {
  color: #eaf6ff;
}
.star-anchor-label.selected {
  color: #fff;
  font-weight: 650;
}
.star-tooltip {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
  pointer-events: none;
  white-space: nowrap;
}
.star-tooltip-card {
  display: flex;
  align-items: stretch;
  gap: 9px;
  padding: 10px 12px 10px 10px;
  border-radius: 9px;
  background: linear-gradient(180deg, rgba(13, 20, 34, 0.97) 0%, rgba(8, 13, 23, 0.97) 100%);
  border: 1px solid color-mix(in srgb, var(--star-color) 32%, rgba(148, 174, 214, 0.22));
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--star-color) 38%, rgba(255, 255, 255, 0.08)),
    0 12px 28px rgba(0, 0, 0, 0.62),
    0 0 20px color-mix(in srgb, var(--star-color) 14%, transparent);
  color: #edf5ff;
  animation: star-tip-in 0.14s cubic-bezier(0.22, 1, 0.36, 1);
}
.star-tooltip-accent {
  flex-shrink: 0;
  width: 2.5px;
  border-radius: 999px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--star-color) 92%, #ffffff) 0%,
    color-mix(in srgb, var(--star-color) 48%, transparent) 100%
  );
  box-shadow: 0 0 8px color-mix(in srgb, var(--star-color) 62%, transparent);
}
.star-tooltip-body {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}
.star-tooltip-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.star-tooltip-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  font-weight: 620;
  line-height: 1.25;
  letter-spacing: 0.01em;
  color: #f2f7ff;
}
.star-tooltip-orbit {
  flex-shrink: 0;
  display: inline-flex;
  align-items: baseline;
  gap: 2.5px;
  padding: 1.5px 6px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 1.25;
  font-weight: 500;
  color: color-mix(in srgb, var(--star-color) 62%, #d8f1ff);
  background: color-mix(in srgb, var(--star-color) 12%, rgba(12, 19, 34, 0.9));
  border: 1px solid color-mix(in srgb, var(--star-color) 28%, rgba(148, 174, 214, 0.14));
}
.star-tooltip-orbit b {
  font: 600 10.5px/1 var(--canvas-mono, monospace);
  font-variant-numeric: tabular-nums;
  color: color-mix(in srgb, var(--star-color) 36%, #ffffff);
}
.star-tooltip-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  font: 11px/1.35 var(--canvas-mono, monospace);
  letter-spacing: 0.01em;
  color: #adc1dc;
}
@keyframes star-tip-in {
  from {
    opacity: 0;
    transform: translate3d(0, 3px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .star-tooltip-card {
    animation: none;
  }
}
</style>
