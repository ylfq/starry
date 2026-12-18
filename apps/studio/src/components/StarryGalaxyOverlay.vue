<script setup lang="ts">
/**
 * 繁星（Starry）「星座星河」实时动态 WebGPU 叠加渲染层。
 *
 * 架构与美学设计：
 * - 零离线 CPU 贴图预烘焙，100% 由共享 `GPUContext`（WebGPU + 原生 WGSL）逐像素实时动态计算：
 *   1. 三维流体域扭曲（3D Domain-Warped FBM）旋臂星云、电离等离子激波丝缕、动态暗尘裂隙与深空视差微星尘；
 *   2. GPU 多实例高能等离子星座光轨与沿数据流向飞行的双向光子数据彗星；
 *   3. GPU 多实例韦伯级（JWST）光学衍射恒星、实时湍流日冕、光谱色散艾里环、局部星团电离气云与全息轨道锁定环；
 * - 严格保持「仅真实节点成星」的精确空间拓扑映射，支持悬停检视、单击选中节点与双击跃迁聚焦；
 * - 正常节点图编辑态（`progress <= 0.005`）完全休眠不运行帧循环。
 */

import type { NodeRenderMeta, Point } from '@starry/node-canvas'
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GalaxyGpuRenderer } from '../editor/canvas/GalaxyGpuRenderer'
import {
  buildGalaxyField,
  computeStarZoomScale,
  type GalaxyField,
  type GalaxyStar,
} from '../editor/canvas/galaxyField'
import { gpuServiceKey } from '../gpu'
import type { Graph } from '../graph'

const props = defineProps<{
  graph: Graph
  metaById: ReadonlyMap<string, NodeRenderMeta>
  bounds: { readonly width: number; readonly height: number }
  offset: Point
  zoom: number
  /** 当前是否处于星图激活态（达到缩放阈值即直接激活，无分阶延迟）。 */
  active: boolean
  /** 整层统一过渡不透明度进度（`0` = 节点编辑态，`1` = 星图态）。 */
  progress: number
  selected: string
  selectedIds: ReadonlySet<string>
}>()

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
const hoveredStarId = ref<string | null>(null)

const isVisible = computed(() => props.progress > 0.002)
const isInteractive = computed(() => props.active)

let cachedGraphRef: Graph | null = null
let cachedFieldRef: GalaxyField | null = null

const field = computed<GalaxyField | null>(() => {
  if (!isVisible.value) return null
  if (cachedFieldRef && cachedGraphRef === props.graph) {
    return cachedFieldRef
  }
  cachedGraphRef = props.graph
  cachedFieldRef = buildGalaxyField(props.graph, props.metaById)
  return cachedFieldRef
})

const hoveredStar = computed<GalaxyStar | null>(() => {
  if (!hoveredStarId.value || !field.value) return null
  return field.value.stars.find(s => s.id === hoveredStarId.value) ?? null
})

/** 悬停提示框实时跟随视口平移与缩放阻尼同步计算，绝不滞留旧屏幕坐标。 */
const hoveredScreen = computed<Point>(() => {
  const s = hoveredStar.value
  if (!s) return { x: 0, y: 0 }
  return {
    x: s.worldX * props.zoom + props.offset.x,
    y: s.worldY * props.zoom + props.offset.y,
  }
})

interface AnchorLabelItem {
  readonly id: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly side: -1 | 1
  readonly role: 'input' | 'output' | 'normal'
  readonly color: string
}

/** 关键锚点星（输入源星、输出终点主星）与当前选中星的清晰矢量文字注记（亚像素刚性跟随恒星）。 */
const visibleLabels = computed<readonly AnchorLabelItem[]>(() => {
  if (!field.value) return []
  const w = props.bounds.width
  const h = props.bounds.height
  const ox = props.offset.x
  const oy = props.offset.y
  const z = props.zoom
  const starScale = computeStarZoomScale(z)
  const items: AnchorLabelItem[] = []

  for (const s of field.value.stars) {
    const isSelected = props.selectedIds.has(s.id)
    if (s.role === 'normal' && !isSelected) continue
    if (hoveredStarId.value === s.id) continue
    const sx = s.worldX * z + ox
    const sy = s.worldY * z + oy
    if (sx < -140 || sx > w + 140 || sy < -48 || sy > h + 48) continue
    const gap = (s.clearance + 7.5) * starScale + 3
    items.push({
      id: s.id,
      title: s.title,
      x: sx + s.labelSide * gap,
      y: sy,
      side: s.labelSide,
      role: s.role,
      color: s.colorHex,
    })
  }
  return items
})

// ── WebGPU 按需节流 rAF 调度与同帧 DOM 文字零延迟锁步同步 ──
const GALAXY_IDLE_INTERVAL_MS = 1000 / 30 - 1
const GALAXY_ACTIVE_INTERVAL_MS = 1000 / 60 - 1
/** WebGPURenderer 已启用硬件 4x MSAA，控制总物理像素预算在 1.3M 以内，避免高分屏/高刷屏 GPU 满载。 */
const GALAXY_MAX_PIXELS = 1_300_000

let rafId = 0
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
  const p = props.progress
  const data = field.value
  if (p <= 0.002 || !data || !canvasEl.value) return

  const w = Math.max(1, props.bounds.width)
  const h = Math.max(1, props.bounds.height)
  lastDrawMs = nowMs
  lastDrawnOx = props.offset.x
  lastDrawnOy = props.offset.y
  lastDrawnZoom = props.zoom
  lastDrawnW = w
  lastDrawnH = h

  // 星河全为解析抗锯齿光晕且已启用硬件 4x MSAA，按 1.0 DPR 与 1.3M 像素预算自适应缩放即可保持锐利且显著降耗
  const area = w * h
  const dpr = area > GALAXY_MAX_PIXELS ? Math.max(0.5, Math.sqrt(GALAXY_MAX_PIXELS / area)) : 1
  gpuRenderer.setCanvas(canvasEl.value)
  gpuRenderer.render(
    {
      field: data,
      width: w,
      height: h,
      dpr,
      offset: props.offset,
      zoom: props.zoom,
      progress: p,
      timeSec: reducedMotion ? 2.4 : nowMs * 0.001,
      hoveredStarId: hoveredStarId.value,
      selectedIds: props.selectedIds,
    },
    () => {
      // 异步 WGSL 预编译完成后立即唤醒重绘首帧
      lastDrawMs = 0
      if (isVisible.value && !pageHidden) scheduleLoop()
    },
  )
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
  const hitR = Math.max(15, 23 * computeStarZoomScale(z))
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

let lastPtrX = -9999
let lastPtrY = -9999

function handleSurfacePointerMove(localPt: Point): void {
  if (!isInteractive.value) {
    if (hoveredStarId.value) hoveredStarId.value = null
    return
  }
  if (Math.abs(localPt.x - lastPtrX) + Math.abs(localPt.y - lastPtrY) < 1.5) return
  lastPtrX = localPt.x
  lastPtrY = localPt.y
  const hit = hitTestStar(localPt.x, localPt.y)
  if ((hit?.id ?? null) === hoveredStarId.value) return
  hoveredStarId.value = hit?.id ?? null
}

function handleSurfacePointerLeave(): void {
  lastPtrX = -9999
  lastPtrY = -9999
  hoveredStarId.value = null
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
  handleSurfacePointerMove,
  handleSurfacePointerLeave,
  handleSurfaceClick,
  handleSurfaceDblClick,
})

watch(canvasEl, el => {
  gpuRenderer.setCanvas(el)
  if (el && isVisible.value) scheduleLoop()
})

watch(isVisible, visible => {
  if (!visible) {
    hoveredStarId.value = null
    stopLoop()
    gpuRenderer.setCanvas(null)
    return
  }
  scheduleLoop()
})

watch(
  [
    () => props.progress,
    () => props.offset,
    () => props.zoom,
    () => props.bounds,
    field,
    hoveredStarId,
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
      drawFrame(now)
    }
    if (reducedMotion) scheduleLoop()
    else if (!rafId && !pageHidden) scheduleLoop()
  },
  { flush: 'post' },
)

function onVisibilityChange(): void {
  pageHidden = document.hidden
  if (pageHidden) stopLoop()
  else if (isVisible.value) scheduleLoop()
}

let motionQuery: MediaQueryList | null = null
function onMotionChange(e: MediaQueryListEvent): void {
  reducedMotion = e.matches
  if (isVisible.value) scheduleLoop()
}

onMounted(() => {
  motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
  reducedMotion = motionQuery?.matches ?? false
  motionQuery?.addEventListener('change', onMotionChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (isVisible.value) scheduleLoop()
})

onBeforeUnmount(() => {
  stopLoop()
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
    <canvas ref="canvasEl" class="starry-galaxy-canvas" />

    <div v-if="visibleLabels.length > 0" class="star-anchor-labels">
      <span
        v-for="lbl in visibleLabels"
        :key="lbl.id"
        class="star-anchor-label"
        :class="lbl.role"
        :style="{
          transform: `translate3d(${lbl.x}px, ${lbl.y}px, 0) translate(${lbl.side < 0 ? '-100%' : '0'}, -50%)`,
          '--lbl-tint': lbl.color,
        }"
      >
        {{ lbl.title }}
      </span>
    </div>

    <div
      v-if="hoveredStar && isInteractive"
      class="star-tooltip"
      :style="{
        transform: `translate3d(${Math.min(bounds.width - 200, Math.max(12, hoveredScreen.x + 18))}px, ${Math.max(12, hoveredScreen.y - 46)}px, 0)`,
        '--star-color': hoveredStar.colorHex,
      }"
    >
      <div class="star-tooltip-head">
        <i />
        <strong>{{ hoveredStar.title }}</strong>
        <span>{{ hoveredStar.subtitle }}</span>
      </div>
      <small>{{ hoveredStar.degree }} 条星轨 · 双击跃迁聚焦</small>
    </div>

    <div
      v-if="field"
      class="galaxy-banner"
      :style="{ pointerEvents: active ? 'auto' : 'none' }"
      @pointerdown.stop
    >
      <span class="galaxy-spark">✦</span>
      <span class="galaxy-title">繁星 · 星河</span>
      <button type="button" class="galaxy-return" @click="emit('exit-galaxy')">返回节点图</button>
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
  font-size: 10.5px;
  font-weight: 560;
  letter-spacing: 0.03em;
  color: color-mix(in srgb, var(--lbl-tint) 38%, #eaf5ff);
  text-shadow:
    0 1px 4px rgba(3, 6, 14, 0.95),
    0 0 10px rgba(3, 6, 14, 0.9);
  white-space: nowrap;
}
.star-anchor-label.output {
  color: #ffe8bd;
}
.star-tooltip {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
  pointer-events: none;
  display: grid;
  gap: 2px;
  padding: 7px 11px;
  border-radius: 7px;
  background: rgba(7, 12, 24, 0.95);
  border: 1px solid color-mix(in srgb, var(--star-color) 52%, #2a3d58);
  box-shadow:
    0 12px 32px rgba(0, 0, 0, 0.6),
    0 0 16px color-mix(in srgb, var(--star-color) 22%, transparent);
  color: #ecf4ff;
  white-space: nowrap;
}
.star-tooltip-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.star-tooltip-head i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--star-color);
  box-shadow: 0 0 10px var(--star-color);
}
.star-tooltip-head strong {
  font-size: 12px;
  font-weight: 620;
}
.star-tooltip-head span {
  font: 10px var(--canvas-mono, monospace);
  color: #8fa7c4;
}
.star-tooltip small {
  font-size: 10px;
  color: #7ee7ff;
}
.galaxy-banner {
  position: absolute;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 5px 8px 5px 14px;
  border-radius: 999px;
  background: rgba(7, 12, 24, 0.94);
  border: 1px solid rgba(56, 232, 255, 0.36);
  box-shadow:
    0 10px 30px rgba(0, 0, 0, 0.6),
    0 0 18px rgba(56, 232, 255, 0.16);
  color: #e4f3ff;
  font-size: 12px;
  white-space: nowrap;
}
.galaxy-spark {
  color: #38e8ff;
  font-size: 13px;
  text-shadow: 0 0 8px #38e8ff;
}
.galaxy-title {
  font-weight: 650;
  letter-spacing: 0.05em;
  color: #f4f9ff;
}
.galaxy-return {
  border: 1px solid rgba(56, 232, 255, 0.42);
  background: rgba(56, 232, 255, 0.15);
  color: #dcfcff;
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 11px;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease;
}
.galaxy-return:hover {
  background: rgba(56, 232, 255, 0.28);
  border-color: rgba(56, 232, 255, 0.78);
  color: #fff;
}
</style>
