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

/** 画布框架注释最小尺寸与字段长度约束（不进入计算图）。 */
export const FRAME_MIN_WIDTH = 120
export const FRAME_MIN_HEIGHT = 60
export const FRAME_TITLE_MAX_LEN = 120
export const FRAME_TEXT_MAX_LEN = 4000

/** 与节点强调色风格一致的 8 色框架预设色板。 */
export const FRAME_COLOR_PRESETS: readonly { readonly hex: string; readonly label: string }[] = [
  { hex: '#64748b', label: '岩灰' },
  { hex: '#38e8ff', label: '天青' },
  { hex: '#60a5fa', label: '蔚蓝' },
  { hex: '#818cf8', label: '靛蓝' },
  { hex: '#a78bfa', label: '紫罗兰' },
  { hex: '#34d399', label: '翠绿' },
  { hex: '#f59e0b', label: '琥珀' },
  { hex: '#f472b6', label: '玫瑰' },
] as const

/** 画布框架注释数据模型（独立于计算图节点，按几何包含关系联动移动）。 */
export interface CanvasFrame {
  id: string
  x: number
  y: number
  width: number
  height: number
  title: string
  text: string
  color: string
}
