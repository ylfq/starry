/**
 * 通用节点图基础数据模型（完全领域无关、零框架依赖）。
 */

/** 节点最小结构契约：包含唯一标识、类型名与世界坐标。 */
export interface BaseGraphNode {
  readonly id: string
  readonly kind: string
  readonly x: number
  readonly y: number
}

/** 节点间单向数据连线最小结构契约。 */
export interface BaseGraphEdge {
  readonly from: string
  readonly to: string
  readonly input: string
  readonly output?: string | undefined
}

/** 通用节点图只读视图。 */
export interface BaseGraph<
  TNode extends BaseGraphNode = BaseGraphNode,
  TEdge extends BaseGraphEdge = BaseGraphEdge,
> {
  readonly nodes: readonly TNode[]
  readonly edges: readonly TEdge[]
}

/** 端口寻址标识：输入由 `(id, input)` 定位，输出由 `(id, output?)` 定位。 */
export type PortRef =
  | { readonly id: string; readonly input: string; readonly output?: never }
  | { readonly id: string; readonly input?: never; readonly output: string | undefined }

/** 建立连线的结果契约。 */
export type ConnectOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string }
