/** `@starry/node-canvas/core` Headless 纯逻辑入口（零 Vue 依赖）。 */

export type {
  BaseGraph,
  BaseGraphEdge,
  BaseGraphNode,
  ConnectOutcome,
  PortRef,
} from './GraphModel'
export {
  collectAffectedDescendants,
  collectAncestors,
  computeSubgraphKey,
  hasMatchingAncestor,
  indexGraphAdjacency,
  type GraphAdjacencyIndex,
} from './GraphTopology'
export { wirePath, type Point } from './WirePath'
export {
  DEFAULT_LAYOUT_METRICS,
  cardHeightFromCounts,
  computePortAnchor,
  portsStartY,
  previewBoxPosition,
  type CanvasLayoutMetrics,
  type LayoutNodeShape,
} from './LayoutEngine'
