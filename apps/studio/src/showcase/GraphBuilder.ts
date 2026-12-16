/**
 * 着色器案例节点图网格构图器与预设节点快捷工厂。
 * 统一采用宽松的列步距（310px）与泳道行步距（220px），保证案例画布整洁无重叠。
 */

import { makeNode, type Edge, type GNode, type Graph, type Kind, type Params } from '../graph'

/** 案例画布网格列间距（像素，扣除最大卡片宽度 212px 后仍保留约 98px 连线通道）。 */
export const COL_STEP = 310
/** 案例画布网格泳道行间距（像素）。 */
export const ROW_STEP = 220

/** 构图器添加单个节点时的可选覆写项。 */
export interface BuilderNodeOptions {
  signature?: string
  params?: Params
  id?: string
  preview?: boolean
  previewShape?: 'plane' | 'sphere'
  x?: number
  y?: number
}

/** 案例节点图构造器：提供稳定节点 ID、整洁网格坐标和类型安全参数覆盖。 */
export class GraphBuilder {
  private readonly nodes: GNode[] = []
  private readonly edges: Edge[] = []
  private readonly counts = new Map<string, number>()

  /** 在指定网格 `(col, row)`（或显式像素坐标 `x, y`）处追加一个节点并返回其唯一标识。 */
  node(kind: Kind, col: number, row: number, options?: BuilderNodeOptions): string {
    const seq = (this.counts.get(kind) ?? 0) + 1
    this.counts.set(kind, seq)
    const id = options?.id ?? `${kind}-${seq}`
    const x = Math.round(options?.x ?? col * COL_STEP)
    const y = Math.round(options?.y ?? row * ROW_STEP)
    const base = makeNode(kind, x, y, options?.signature)
    this.nodes.push({
      ...base,
      id,
      params: { ...base.params, ...options?.params },
      ...(options?.preview !== undefined ? { preview: options.preview } : {}),
      ...(options?.previewShape !== undefined ? { previewShape: options.previewShape } : {}),
    })
    return id
  }

  /** 建立从上游节点输出到下游节点输入的单向连线（多输出节点通过 `output` 指定端口键）。 */
  link(from: string, to: string, input: string, output?: string): void {
    this.edges.push(output !== undefined ? { from, output, to, input } : { from, to, input })
  }

  /** 导出组装完成的节点图对象。 */
  build(): Graph {
    return { nodes: this.nodes, edges: this.edges }
  }
}

/** 为经典材质案例构造带固定 `-1` 标识与自定义参数的单节点实例。 */
export function presetNode(kind: Kind, x: number, y: number, overrides?: Params): GNode {
  const node = makeNode(kind, x, y)
  return { ...node, id: `${kind}-1`, params: { ...node.params, ...overrides } }
}
