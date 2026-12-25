/**
 * `@starry/node-canvas` 通用节点图与画布渲染子包统一导出入口。
 * 不含任何 WGSL、Three.js 或 WebGPU 依赖，宿主通过 `CanvasAdapter` 与 Vue 插槽接入领域逻辑。
 */

export * from './core'

export type {
  CanvasAdapter,
  CanvasDragDropAdapter,
  DragGhostPreview,
  NodeRenderMeta,
  PortTipContent,
  PortVisualStyle,
  RenderInputPort,
  RenderOutputPort,
} from './adapter/CanvasAdapter'

export {
  describeWires,
  indexConnections,
  sameEdge,
  samePort,
  touches,
  type CanvasConnections,
  type CanvasWire,
  type InputSourceRef,
  type WireColorPair,
} from './composables/WireConnections'

export { useViewport, type ViewportController, type ViewportZoomBounds } from './composables/useViewport'
export { useCanvasDrag, type CanvasDrag, type CanvasDragOptions } from './composables/useCanvasDrag'
export { useCanvasFrames, type CanvasFramesOptions, type FrameResizeHandle } from './composables/useCanvasFrames'
export { useCanvasWiring, type CanvasWiringOptions, type PortVisualStates } from './composables/useCanvasWiring'
export { useCanvasDrop } from './composables/useCanvasDrop'
export { paintAdaptiveDotGrid, useDotGrid } from './composables/useDotGrid'
export { vPortTip } from './directives/vPortTip'
export { vTip, type UiTipSpec, type UiTipValue } from './directives/vTip'
export {
  configureTooltipClipSelectors,
  dismissActiveTooltip,
  suppressHoverUntilMove,
  suspendTooltips,
  type TooltipPlacement,
} from './directives/tooltipCoordinator'

export { default as CanvasIcon, type CanvasIconName } from './components/CanvasIcon.vue'
export { default as CanvasToolbar } from './components/CanvasToolbar.vue'
export { default as CanvasWireLayer } from './components/CanvasWireLayer.vue'
export { default as CanvasNodeCard } from './components/CanvasNodeCard.vue'
export { default as FrameLayer } from './components/FrameLayer.vue'
export { default as GraphCanvas } from './components/GraphCanvas.vue'
export { default as ScrubNumberField, type ScrubValueMode } from './components/ScrubNumberField.vue'
