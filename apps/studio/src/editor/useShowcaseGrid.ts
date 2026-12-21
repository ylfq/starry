/**
 * 案例库网格卡片表面生命周期与视口裁剪组合式函数。
 * 利用 `IntersectionObserver` 仅激活可视区域内的案例 WebGPU 表面，
 * 并通过 `ResizeObserver` 自适应调整每张卡片画布的物理像素尺寸。
 */

import { onBeforeUnmount, onMounted, watch, type ComponentPublicInstance, type Ref } from 'vue'
import type { PreviewMode, ShowcaseRenderer } from '../gpu'
import type { ShowcaseId } from '../showcase'

function cardSurfaceKey(id: ShowcaseId): string {
  return 'card:' + id
}

/** 绑定案例卡片舞台容器与 `<canvas>` 元素到 `ShowcaseRenderer`。 */
export function useShowcaseGrid(renderer: ShowcaseRenderer, galleryMode: Ref<PreviewMode>) {
  const cardContainers = new Map<ShowcaseId, HTMLElement>()
  const cardCanvases = new Map<ShowcaseId, HTMLCanvasElement>()
  const visibleCards = new Set<ShowcaseId>()
  let intersectionObserver: IntersectionObserver | undefined
  let resizeObserver: ResizeObserver | undefined

  function measureCard(id: ShowcaseId): { width: number; height: number } {
    const el = cardContainers.get(id)
    if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return { width: 280, height: 210 }
    // 网格卡片配合硬件 4x MSAA，限制 DPR<=1.25 与 360×270 上限可显著削减多画布并发填充率开销
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25)
    const width = Math.max(160, Math.min(360, Math.round(el.clientWidth * dpr)))
    const height = Math.max(120, Math.min(270, Math.round(el.clientHeight * dpr)))
    return { width, height }
  }

  function syncCardSurface(id: ShowcaseId): void {
    const canvas = cardCanvases.get(id)
    if (!canvas) return
    const { width, height } = measureCard(id)
    renderer.attach(cardSurfaceKey(id), id, canvas, {
      width,
      height,
      mode: galleryMode.value,
      autoSpin: galleryMode.value === 'sphere',
      visible: visibleCards.has(id),
      priority: 1,
    })
  }

  /** 绑定/解绑单张案例卡片的预览舞台容器，用于观测视口可见性与尺寸变化。 */
  function bindCardStage(id: ShowcaseId, el: Element | ComponentPublicInstance | null): void {
    const prev = cardContainers.get(id)
    if (prev && prev !== el) {
      intersectionObserver?.unobserve(prev)
      resizeObserver?.unobserve(prev)
      cardContainers.delete(id)
      visibleCards.delete(id)
    }
    if (el instanceof HTMLElement) {
      el.dataset.showcaseId = id
      cardContainers.set(id, el)
      intersectionObserver?.observe(el)
      resizeObserver?.observe(el)
      // 首屏同步判断是否在可视区域内，避免等待首轮观察回调
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0 && rect.bottom >= -40 && rect.top <= window.innerHeight + 40) {
        visibleCards.add(id)
      }
      syncCardSurface(id)
    }
  }

  /** 绑定/解绑单张案例卡片的 `<canvas>` 表面。 */
  function bindCardCanvas(id: ShowcaseId, el: Element | ComponentPublicInstance | null): void {
    const prev = cardCanvases.get(id)
    if (el instanceof HTMLCanvasElement) {
      if (prev === el) return
      cardCanvases.set(id, el)
      syncCardSurface(id)
    } else if (prev) {
      cardCanvases.delete(id)
      renderer.detach(cardSurfaceKey(id), prev)
    }
  }

  watch(galleryMode, mode => {
    for (const id of cardCanvases.keys()) {
      renderer.update(cardSurfaceKey(id), {
        mode,
        autoSpin: mode === 'sphere',
      })
    }
  })

  onMounted(() => {
    intersectionObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.showcaseId as ShowcaseId | undefined
          if (!id) continue
          if (entry.isIntersecting) visibleCards.add(id)
          else visibleCards.delete(id)
          renderer.update(cardSurfaceKey(id), { visible: entry.isIntersecting })
        }
      },
      { rootMargin: '40px 0px' },
    )

    resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.showcaseId as ShowcaseId | undefined
        if (!id) continue
        const { width, height } = measureCard(id)
        renderer.update(cardSurfaceKey(id), { width, height })
      }
    })

    for (const [id, el] of cardContainers) {
      intersectionObserver.observe(el)
      resizeObserver.observe(el)
      syncCardSurface(id)
    }
  })

  onBeforeUnmount(() => {
    intersectionObserver?.disconnect()
    resizeObserver?.disconnect()
  })

  return { bindCardStage, bindCardCanvas }
}
