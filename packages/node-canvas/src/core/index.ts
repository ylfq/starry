/** `@starry/node-canvas/core` Headless 纯逻辑入口（零 Vue、零 DOM 依赖）。 */

export {
  FRAME_COLOR_PRESETS,
  FRAME_MIN_HEIGHT,
  FRAME_MIN_WIDTH,
  FRAME_TEXT_MAX_LEN,
  FRAME_TITLE_MAX_LEN,
  type BaseGraph,
  type BaseGraphEdge,
  type BaseGraphNode,
  type CanvasFrame,
  type ConnectOutcome,
  type PortRef,
} from './GraphModel'
export {
  collectAffectedDescendants,
  collectAncestors,
  computeSubgraphKey,
  hasMatchingAncestor,
  indexGraphAdjacency,
  type GraphAdjacencyIndex,
} from './GraphTopology'
export { boundsIntersect, wireBounds, wirePath, type Point, type WorldBounds } from './WirePath'
export {
  DEFAULT_DOT_GRID_STEP,
  DOT_GRID_COARSEN_PX,
  DOT_GRID_RADIUS_PX,
  DOT_GRID_SUBDIVIDE_PX,
  computeDotGridRange,
  resolveDotGridLayers,
  resolveDotGridOctave,
  type DotGridIndexRange,
  type DotGridLayer,
  type DotGridTransitionInput,
} from './DotGrid'
export {
  DEFAULT_LAYOUT_METRICS,
  KNOT_DIAMETER,
  cardHeightFromCounts,
  computePortAnchor,
  nodeDimensions,
  portsStartY,
  previewBoxPosition,
  type CanvasLayoutMetrics,
  type LayoutNodeShape,
} from './LayoutEngine'
