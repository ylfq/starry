<script setup lang="ts" generic="TEdge extends BaseGraphEdge = BaseGraphEdge">
/**
 * 通用画布连线 SVG 渲染层（含跨类型线性渐变、宽命中热区与悬空预览虚线）。
 */

import { sameEdge, touches, type CanvasWire } from '../composables/WireConnections'
import type { BaseGraphEdge, PortRef } from '../core/GraphModel'
import type { Point } from '../core/WirePath'

defineProps<{
  wires: readonly CanvasWire<TEdge>[]
  blendedWires: readonly CanvasWire<TEdge>[]
  looseWire: { type: string; stroke: string; d: string } | undefined
  pendingOutput: string | undefined
  selectedWire: TEdge | undefined
  hoveredPort: PortRef | undefined
  focusedPort: PortRef | undefined
}>()

const emit = defineEmits<{
  'select-wire': [edge: TEdge]
  'hover-wire': [edge: TEdge | undefined]
  disconnect: [to: string, input: string]
  'insert-reroute': [edge: TEdge, clientPoint: Point]
}>()

function onWireHitPointerDown(event: PointerEvent, edge: TEdge): void {
  if (event.button !== 0) return
  event.stopPropagation()
  if (event.altKey) {
    event.preventDefault()
    emit('insert-reroute', edge, { x: event.clientX, y: event.clientY })
    return
  }
  emit('select-wire', edge)
}
</script>

<template>
  <svg class="wires" aria-label="节点连接">
    <defs>
      <linearGradient
        v-for="wire in blendedWires"
        :id="wire.gradientId"
        :key="wire.gradientId"
        gradientUnits="userSpaceOnUse"
        :x1="wire.x1"
        :y1="wire.y1"
        :x2="wire.x2"
        :y2="wire.y2"
      >
        <stop offset="0" :stop-color="wire.colors.start" />
        <stop offset="1" :stop-color="wire.colors.end" />
      </linearGradient>
    </defs>
    <g
      v-for="wire in wires"
      :key="wire.edge.to + '/' + wire.edge.input"
      class="wire-group"
      :data-source-type="wire.sourceType"
      :data-target-type="wire.targetType"
      :data-source-output="wire.edge.output"
      :class="{
        highlighted:
          sameEdge(selectedWire, wire.edge) || touches(hoveredPort, wire.edge) || touches(focusedPort, wire.edge),
      }"
      @pointerenter="emit('hover-wire', wire.edge)"
      @pointerleave="emit('hover-wire', undefined)"
    >
      <path :d="wire.d" :stroke="wire.stroke" class="wire-visible" />
      <path
        :d="wire.d"
        class="wire-hit"
        @pointerdown="onWireHitPointerDown($event, wire.edge)"
        @dblclick.stop="emit('disconnect', wire.edge.to, wire.edge.input)"
        @contextmenu.prevent.stop="emit('disconnect', wire.edge.to, wire.edge.input)"
      />
    </g>
    <path
      v-if="looseWire"
      :d="looseWire.d"
      :stroke="looseWire.stroke"
      :data-port-type="looseWire.type"
      :data-source-output="pendingOutput"
      class="loose-wire"
    />
  </svg>
</template>

<style scoped>
.wires {
  position: absolute;
  left: 0;
  top: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  pointer-events: none;
  z-index: 0;
}
.wire-visible,
.loose-wire,
.wire-hit {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.wire-visible {
  stroke-width: 2.1;
  opacity: 0.94;
}
.wire-group:hover .wire-visible,
.highlighted .wire-visible {
  stroke-width: 3.5;
  opacity: 1;
}
.wire-hit {
  stroke: transparent;
  stroke-width: 14;
  pointer-events: stroke;
  cursor: pointer;
}
.loose-wire {
  stroke-dasharray: 6 5;
  stroke-width: 2;
}
</style>
