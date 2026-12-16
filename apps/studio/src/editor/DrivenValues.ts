/**
 * 连线驱动参数的实时展示态计算与格式化工具。
 * 将 GPU 回读得到的上游端口实时值映射到属性栏与节点内联控件所需的展示模型，
 * 并直接依赖纯逻辑模块 `ReadoutPlanner`，避免在轻量子组件中引入 WebGPU 依赖。
 */

import { outputTypeOf, paramsOf, type GNode, type Graph, type Param, type RangeParam } from '../graph'
import {
  formatScalarReadout,
  formatTypedScalar,
  readoutPortKey,
  type PortReadout,
} from '../gpu/ReadoutPlanner'
import { laneCount, matrixSize, type MatrixType, type ScalarType, type VectorType } from '../math'

/**
 * 已连接输入参数的实时展示状态：
 * - `spatial`：上游依赖 UV/采样坐标，逐像素变化，无单一常数值；
 * - `pending`：非空间上游正在等待 GPU 回读首帧结果；
 * - `scalar` / `color` / `tuple`：非空间上游的当前实时有效值（含标量到向量广播展开）。
 */
export type DrivenParamState =
  | { kind: 'spatial' }
  | { kind: 'pending' }
  | { kind: 'scalar'; value: number; text: string; valueType: ScalarType }
  | { kind: 'color'; hex: string; rgb: [number, number, number] }
  | { kind: 'tuple'; value: number[]; valueType: VectorType | MatrixType }

/** 将归一化 `[0, 1]` RGB 分量编码为 `#rrggbb` 十六进制色串。 */
function rgbToHex(r: number, g: number, b: number): string {
  const channel = (v: number) =>
    Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

/** 格式化向量或矩阵元组中的单个分量显示文本。 */
export function formatTupleLane(value: number, lane: ScalarType): string {
  if (lane === 'bool') return value ? 'T' : 'F'
  if (lane === 'int' || lane === 'uint') return String(Math.trunc(value))
  return formatScalarReadout(value)
}

/** 生成连线驱动标量/等待/空间参数的统一紧凑文本。 */
export function drivenRangeText(state: DrivenParamState): string {
  if (state.kind === 'scalar') return state.text
  if (state.kind === 'spatial') return 'f(uv)'
  return '…'
}

/** 计算有界范围参数在连线驱动时的填充进度百分比字符串；无界或不可用时返回 `null`。 */
export function drivenRangeFill(param: RangeParam, state: DrivenParamState | undefined): string | null {
  if (!state || param.softRange || state.kind !== 'scalar') return null
  if (!Number.isFinite(state.value) || param.max <= param.min) return null
  const pct = Math.max(0, Math.min(100, ((state.value - param.min) / (param.max - param.min)) * 100))
  return `${pct}%`
}

/** 将单个上游输出端口的实时 GPU 读数转换为目标参数属性当前生效的展示值。 */
export function resolveDrivenParam(
  param: Param,
  sourceNode: GNode,
  sourceOutput: string | undefined,
  portReadouts: Readonly<Record<string, PortReadout>>,
  spatialNodes: ReadonlySet<string>,
): DrivenParamState {
  if (spatialNodes.has(sourceNode.id)) {
    return { kind: 'spatial' }
  }
  const sourceType = outputTypeOf(sourceNode, sourceOutput)
  if (!sourceType) return { kind: 'pending' }

  const readout = portReadouts[readoutPortKey(sourceNode.id, sourceOutput)]
  if (!readout || readout.type !== sourceType || readout.lanes.length !== laneCount(sourceType)) {
    return { kind: 'pending' }
  }

  if (param.type === 'range') {
    const valueType: ScalarType = param.valueType ?? 'scalar'
    const raw = readout.lanes[0] ?? 0
    return {
      kind: 'scalar',
      value: raw,
      text: formatTypedScalar(raw, valueType),
      valueType,
    }
  }

  if (param.type === 'color') {
    const lanes = readout.lanes
    const r = lanes[0] ?? 0
    const g = lanes.length >= 3 ? lanes[1]! : r
    const b = lanes.length >= 3 ? lanes[2]! : r
    return {
      kind: 'color',
      hex: rgbToHex(r, g, b),
      rgb: [r, g, b],
    }
  }

  if (param.type !== 'tuple') {
    return { kind: 'pending' }
  }

  const expectedCount = laneCount(param.valueType)
  const lanes =
    readout.lanes.length === expectedCount
      ? readout.lanes
      : readout.lanes.length === 1 && !matrixSize(param.valueType)
        ? Array<number>(expectedCount).fill(readout.lanes[0]!)
        : null
  if (!lanes) return { kind: 'pending' }
  return {
    kind: 'tuple',
    value: lanes,
    valueType: param.valueType,
  }
}

/** 批量计算指定节点所有被连线驱动的输入参数展示状态映射（供属性面板使用）。 */
export function resolveNodeDrivenStates(
  graph: Graph,
  node: GNode | undefined,
  portReadouts: Readonly<Record<string, PortReadout>>,
  spatialNodes: ReadonlySet<string>,
): Map<string, DrivenParamState> {
  const states = new Map<string, DrivenParamState>()
  if (!node) return states
  const nodesById = new Map(graph.nodes.map(n => [n.id, n]))
  const paramsByKey = new Map(paramsOf(node).map(p => [p.key, p]))
  for (const edge of graph.edges) {
    if (edge.to !== node.id) continue
    const param = paramsByKey.get(edge.input)
    const source = nodesById.get(edge.from)
    if (!param || !source) continue
    states.set(edge.input, resolveDrivenParam(param, source, edge.output, portReadouts, spatialNodes))
  }
  return states
}
