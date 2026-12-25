/**
 * 画布节点缩略图 WebGPU 表面绑定组合式函数（编辑器层专属 WebGPU 扩展）。
 * 消费通用 `@starry/node-canvas` 透出的视口状态，按视口边界实时裁剪不可见缩略图，
 * 并在缩放稳定 150ms 或设备像素比变化后自适应更新物理像素边长。
 */

import { DEFAULT_LAYOUT_METRICS, type Point } from '@starry/node-canvas'
import {
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { GNode, Graph } from '../../graph'
import { gpuServiceKey, MAX_THUMBNAIL_PIXEL_SIZE } from '../../gpu'
import { watchDevicePixelRatio } from './useDevicePixelRatio'

const previewSize = DEFAULT_LAYOUT_METRICS.previewSize

function computePixelSize(zoom: number): number {
  // WebGPU 渲染器已启用 4x MSAA，限制缩略图 DPR<=1.5 与 200px 上限可降低超 60% 填充率与 MSAA 显存占用
  const dpr = Math.min(1.5, window.devicePixelRatio || 1)
  return Math.max(64, Math.min(MAX_THUMBNAIL_PIXEL_SIZE, Math.round(previewSize * zoom * dpr)))
}

/** 管理画布内所有节点缩略图画布的挂载、视口裁剪与读数透传。 */
export function useGPUThumbnails(
  props: Readonly<{ graph: Graph }>,
  nodesById: ComputedRef<Map<string, GNode>>,
  viewport: {
    bounds: Ref<{ width: number; height: number }>
    offset: Ref<Point>
    zoom: Ref<number>
    previewPosition: (node: GNode) => Point
    suspended?: Ref<boolean>
  },
) {
  const gpu = inject(gpuServiceKey)
  if (!gpu) throw new Error('缺少 GPUService 上下文')

  const canvases = new Map<string, HTMLCanvasElement>()
  const activeVisible = new Set<string>()
  const settledPixelSize = ref(computePixelSize(viewport.zoom.value))
  let zoomTimer = 0
  let stopWatchDpr: (() => void) | null = null

  function isVisible(nodeId: string): boolean {
    if (viewport.suspended?.value) {
      activeVisible.delete(nodeId)
      return false
    }
    const node = nodesById.value.get(nodeId)
    if (!node) {
      activeVisible.delete(nodeId)
      return false
    }
    const { width, height } = viewport.bounds.value
    if (width <= 0 || height <= 0) {
      activeVisible.add(nodeId)
      return true
    }
    const pos = viewport.previewPosition(node)
    const scale = viewport.zoom.value
    const size = previewSize * scale
    const left = pos.x * scale + viewport.offset.value.x
    const top = pos.y * scale + viewport.offset.value.y
    // 滞回边距：进入视口阈值 32px，移出视口阈值 128px，防止平移边界时反复启停缩略图
    const margin = activeVisible.has(nodeId) ? 128 : 32
    const vis = left + size >= -margin && top + size >= -margin && left <= width + margin && top <= height + margin
    if (vis) activeVisible.add(nodeId)
    else activeVisible.delete(nodeId)
    return vis
  }

  function syncAllThumbnails(): void {
    const size = settledPixelSize.value
    for (const id of canvases.keys()) {
      gpu!.updateThumbnailState(id, size, isVisible(id))
    }
  }

  /** Vue 模板 ref 回调：挂载或卸载节点缩略图 `<canvas>`。 */
  function bindCanvas(id: string, el: Element | ComponentPublicInstance | null): void {
    if (el instanceof HTMLCanvasElement) {
      const prev = canvases.get(id)
      if (prev === el) return
      canvases.set(id, el)
      gpu!.attachThumbnail(id, el, settledPixelSize.value, isVisible(id))
    } else {
      const prev = canvases.get(id)
      if (!prev) return
      canvases.delete(id)
      gpu!.detachThumbnail(id, prev)
    }
  }

  watch(
    () => viewport.zoom.value,
    nextZoom => {
      window.clearTimeout(zoomTimer)
      zoomTimer = window.setTimeout(() => {
        zoomTimer = 0
        const nextSize = computePixelSize(nextZoom)
        if (settledPixelSize.value !== nextSize) {
          settledPixelSize.value = nextSize
          syncAllThumbnails()
        }
      }, 150)
    },
  )

  // 合并缩放、平移、容器尺寸与图节点变更至同一后置监听器，避免单帧缩放触发重复遍历
  watch(
    [
      () => viewport.zoom.value,
      () => viewport.offset.value,
      () => viewport.bounds.value,
      () => props.graph.nodes,
      () => viewport.suspended?.value,
    ],
    () => {
      for (const [id, canvas] of canvases) {
        if (!nodesById.value.has(id)) {
          canvases.delete(id)
          gpu.detachThumbnail(id, canvas)
        }
      }
      syncAllThumbnails()
    },
    { flush: 'post' },
  )

  onMounted(() => {
    settledPixelSize.value = computePixelSize(viewport.zoom.value)
    stopWatchDpr = watchDevicePixelRatio(() => {
      settledPixelSize.value = computePixelSize(viewport.zoom.value)
      syncAllThumbnails()
    })
    syncAllThumbnails()
  })

  onBeforeUnmount(() => {
    window.clearTimeout(zoomTimer)
    stopWatchDpr?.()
    stopWatchDpr = null
    for (const [id, canvas] of canvases) {
      gpu.detachThumbnail(id, canvas)
    }
    canvases.clear()
  })

  return {
    readouts: gpu.readoutKernel.values,
    portReadouts: gpu.readoutKernel.portValues,
    readoutNodes: gpu.readoutNodes,
    spatialNodes: gpu.spatialNodes,
    compilingNodes: gpu.compilingNodes,
    bindCanvas,
  }
}
