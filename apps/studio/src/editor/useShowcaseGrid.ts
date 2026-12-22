/**
 * 案例库网格卡片表面生命周期、高分辨率超采样尺寸计算、封面几何视角适配与悬停动态激活组合式函数。
 * 利用 `IntersectionObserver` 仅激活可视区域内的案例 WebGPU 表面，
 * 通过 `ResizeObserver` 以 2× SSAA 超采样（最高 1024px 边长）自适应调整物理像素尺寸，
 * 根据每张卡片当前配置的封面渲染几何自动匹配最佳展示视角，并仅在鼠标悬停动态案例时开启实时帧渲染。
 */

import { onBeforeUnmount, onMounted, ref, watch, type ComponentPublicInstance, type Ref } from 'vue'
import { isRotatablePreviewMode, type PreviewMode, type ShowcaseRenderer } from '../gpu'
import { showcaseInfo, type ShowcaseId } from '../showcase'

/** 卡片预览相对物理屏幕像素的目标线性超采样倍率（2× 对应 2×2 盒滤波 SSAA）。 */
const CARD_SSAA_FACTOR = 2
/** 卡片允许的最高等效 CSS 像素倍率（1x 屏享满额 2× SSAA，2x Retina 屏享 1.25× 超采样）。 */
const CARD_MAX_EFFECTIVE_DPR = 2.5
/** 单张网格卡片的单边物理像素上限。 */
const CARD_MAX_EDGE = 1024
/** 单张网格卡片的总物理像素预算（1:1 正方形最高可达 900×900，兼顾高清晰度与多画布显存安全）。 */
const CARD_MAX_PIXELS = 810_000

/** 各封面渲染几何体在网格静置卡片下的预设展示角度与留白缩放。 */
const COVER_SHAPE_POSES: Record<PreviewMode, { yaw: number; pitch: number; zoom: number }> = {
  plane: { yaw: 0, pitch: 0, zoom: 1 },
  sphere: { yaw: 0, pitch: 0.22, zoom: 0.88 },
  crystal: { yaw: 0.42, pitch: 0.18, zoom: 0.88 },
  box: { yaw: 0.56, pitch: 0.34, zoom: 0.88 },
  torus: { yaw: 0.34, pitch: 0.26, zoom: 0.9 },
  cloth: { yaw: 0, pitch: 0.16, zoom: 0.96 },
}

function cardSurfaceKey(id: ShowcaseId): string {
  return 'card:' + id
}

function snapEvenPixel(raw: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, raw))
  const snapped = Math.round(clamped / 2) * 2
  return Math.max(min, Math.min(max, snapped || min))
}

function poseForCard(id: ShowcaseId, mode: PreviewMode): { yaw: number; pitch: number; zoom: number } {
  const base = COVER_SHAPE_POSES[mode]
  const item = showcaseInfo(id)
  if (mode === item.coverMode && item.coverPose) {
    return {
      yaw: item.coverPose.yaw ?? base.yaw,
      pitch: item.coverPose.pitch ?? base.pitch,
      zoom: item.coverPose.zoom ?? base.zoom,
    }
  }
  return base
}

/** 绑定案例卡片舞台容器与 `<canvas>` 元素到 `ShowcaseRenderer`，并协调封面几何与悬停动态渲染。 */
export function useShowcaseGrid(
  renderer: ShowcaseRenderer,
  cardModes: Ref<Readonly<Record<ShowcaseId, PreviewMode>>>,
) {
  const cardContainers = new Map<ShowcaseId, HTMLElement>()
  const cardCanvases = new Map<ShowcaseId, HTMLCanvasElement>()
  const stageBinders = new Map<ShowcaseId, (el: Element | ComponentPublicInstance | null) => void>()
  const canvasBinders = new Map<ShowcaseId, (el: Element | ComponentPublicInstance | null) => void>()
  const appliedModes = new Map<ShowcaseId, PreviewMode>()
  const visibleCards = new Set<ShowcaseId>()
  const hoveredCardId = ref<ShowcaseId | null>(null)
  let intersectionObserver: IntersectionObserver | undefined
  let resizeObserver: ResizeObserver | undefined

  function measureCard(id: ShowcaseId): { width: number; height: number } {
    const el = cardContainers.get(id)
    if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return { width: 640, height: 640 }
    const cssWidth = el.clientWidth
    const cssHeight = el.clientHeight
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
    const safeDpr = Math.max(1, Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1)
    const targetDpr = Math.min(safeDpr * CARD_SSAA_FACTOR, CARD_MAX_EFFECTIVE_DPR)
    const areaDpr = Math.sqrt(CARD_MAX_PIXELS / Math.max(1, cssWidth * cssHeight))
    const edgeDpr = CARD_MAX_EDGE / Math.max(cssWidth, cssHeight)
    const effectiveDpr = Math.max(0.5, Math.min(targetDpr, areaDpr, edgeDpr))
    const width = snapEvenPixel(cssWidth * effectiveDpr, 240, CARD_MAX_EDGE)
    const height = snapEvenPixel(cssHeight * effectiveDpr, 240, CARD_MAX_EDGE)
    return { width, height }
  }

  function resolveMode(id: ShowcaseId): PreviewMode {
    return cardModes.value[id] ?? showcaseInfo(id).coverMode
  }

  function syncCardSurface(id: ShowcaseId): void {
    const canvas = cardCanvases.get(id)
    if (!canvas) return
    if (!visibleCards.has(id) && hoveredCardId.value !== id) return
    const { width, height } = measureCard(id)
    const mode = resolveMode(id)
    const pose = poseForCard(id, mode)
    appliedModes.set(id, mode)
    renderer.attach(cardSurfaceKey(id), id, canvas, {
      width,
      height,
      mode,
      yaw: pose.yaw,
      pitch: pose.pitch,
      zoom: pose.zoom,
      autoSpin: isRotatablePreviewMode(mode),
      hovered: hoveredCardId.value === id,
      visible: true,
      priority: 1,
    })
  }

  /** 更新单张卡片的鼠标悬停状态，同一时刻仅允许最多一张动态卡片处于实时渲染态。 */
  function setCardHovered(id: ShowcaseId, hovered: boolean): void {
    if (hovered) {
      const prev = hoveredCardId.value
      if (prev && prev !== id) {
        renderer.update(cardSurfaceKey(prev), { hovered: false })
      }
      hoveredCardId.value = id
      renderer.update(cardSurfaceKey(id), { hovered: true })
      return
    }
    if (hoveredCardId.value === id) {
      hoveredCardId.value = null
    }
    renderer.update(cardSurfaceKey(id), { hovered: false })
  }

  /** 清除所有卡片悬停状态（例如进入沉浸预览弹窗或切换筛选条件时）。 */
  function clearCardHover(): void {
    const prev = hoveredCardId.value
    if (!prev) return
    hoveredCardId.value = null
    renderer.update(cardSurfaceKey(prev), { hovered: false })
  }

  /** 绑定/解绑单张案例卡片的预览舞台容器，用于观测视口可见性与尺寸变化。 */
  function bindCardStage(id: ShowcaseId, el: Element | ComponentPublicInstance | null): void {
    const prev = cardContainers.get(id)
    if (prev === el) return
    if (prev) {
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
      if (rect.width > 0 && rect.height > 0 && rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
        visibleCards.add(id)
      }
      syncCardSurface(id)
    }
  }

  /** 返回按 `ShowcaseId` 记忆化的稳定舞台 ref 绑定函数，避免父组件重渲染时重新派发模板 ref。 */
  function stageBinder(id: ShowcaseId): (el: Element | ComponentPublicInstance | null) => void {
    let fn = stageBinders.get(id)
    if (!fn) {
      fn = el => bindCardStage(id, el)
      stageBinders.set(id, fn)
    }
    return fn
  }

  /** 返回按 `ShowcaseId` 记忆化的稳定画布 ref 绑定函数。 */
  function canvasBinder(id: ShowcaseId): (el: Element | ComponentPublicInstance | null) => void {
    let fn = canvasBinders.get(id)
    if (!fn) {
      fn = el => bindCardCanvas(id, el)
      canvasBinders.set(id, fn)
    }
    return fn
  }

  /** 绑定/解绑单张案例卡片的 `<canvas>` 表面。 */
  function bindCardCanvas(id: ShowcaseId, el: Element | ComponentPublicInstance | null): void {
    const prev = cardCanvases.get(id)
    if (el instanceof HTMLCanvasElement) {
      if (prev === el) return
      cardCanvases.set(id, el)
      syncCardSurface(id)
    } else if (prev) {
      if (hoveredCardId.value === id) hoveredCardId.value = null
      cardCanvases.delete(id)
      appliedModes.delete(id)
      renderer.detach(cardSurfaceKey(id), prev)
    }
  }

  watch(
    cardModes,
    modes => {
      for (const id of cardCanvases.keys()) {
        const mode = modes[id] ?? showcaseInfo(id).coverMode
        if (appliedModes.get(id) === mode) continue
        appliedModes.set(id, mode)
        const pose = poseForCard(id, mode)
        renderer.update(cardSurfaceKey(id), {
          mode,
          yaw: pose.yaw,
          pitch: pose.pitch,
          zoom: pose.zoom,
          autoSpin: isRotatablePreviewMode(mode),
        })
      }
    },
    { deep: true },
  )

  onMounted(() => {
    intersectionObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.showcaseId as ShowcaseId | undefined
          if (!id) continue
          if (entry.isIntersecting) {
            visibleCards.add(id)
            syncCardSurface(id)
          } else {
            visibleCards.delete(id)
            // 离开视口且非悬停卡片立即释放高分辨率 WebGPU CanvasTarget，避免多卡同时占用数百 MB 显存
            if (hoveredCardId.value !== id) {
              renderer.detach(cardSurfaceKey(id), cardCanvases.get(id))
            } else {
              renderer.update(cardSurfaceKey(id), { visible: false })
            }
          }
        }
      },
      { rootMargin: '200px 0px' },
    )

    resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.showcaseId as ShowcaseId | undefined
        if (!id || !visibleCards.has(id)) continue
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
    clearCardHover()
    intersectionObserver?.disconnect()
    resizeObserver?.disconnect()
    cardContainers.clear()
    cardCanvases.clear()
    stageBinders.clear()
    canvasBinders.clear()
    appliedModes.clear()
    visibleCards.clear()
  })

  return { bindCardStage, bindCardCanvas, stageBinder, canvasBinder, hoveredCardId, setCardHovered, clearCardHover }
}
